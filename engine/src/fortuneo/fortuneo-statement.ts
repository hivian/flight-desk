import type { FortuneoFile, FortuneoPosition, FortuneoReport, FortuneoStats, FortuneoTrade, FortuneoYear, StatementBroker } from '../../../shared/schemas.ts';
import { formatMoney } from '../../../shared/format.ts';
import { DAY_MS } from '../../../shared/time.ts';
import { t } from '../../../shared/i18n.ts';

// Fortuneo exports a PEA as two CSV files, semicolon-separated, numbers with a comma or a point, dates as dd/MM/yyyy:
//   the stock operations: libellé;Opération;Place;Date;Qté;Prix d'éxé;Montant brut;Courtage;Montant net;Devise
//   the cash account:     Date opération;Date valeur;libellé;Débit;Crédit
// A buy's net amount holds the brokerage; the transaction tax comes as a row of its own, the same day, and joins the
// cost of the shares bought. A sale's net amount is what the cash account got. The cash file holds the deposits and
// the withdrawals, and every other movement of the account. Fortuneo cuts an export at 100 lines: the cash is read
// from the deposits and withdrawals and the stock operations, and a cut file is said.
//
// DeGiro exports an account as two CSV files too, comma-separated, numbers quoted with a comma, dates dd-MM-yyyy:
//   the transactions: Date,Heure,Produit,Code ISIN,Place boursière sectionnée,Lieu d'exécution,Quantité,Cours,,Montant
//                     devise locale,,Montant EUR,Taux de change,Frais conversion AutoFX,Frais de courtage et/ou de
//                     parties,Montant négocié EUR,ID Ordre
//   the account:      Date,Heure,Date de,Produit,Code ISIN,Description,FX,Mouvements,,Solde,,ID Ordre
// A transaction's « Montant négocié EUR » is all in, brokerage and conversion fee included, a buy negative. The
// account file holds every movement in every currency: the deposits and withdrawals, the dividends in their own
// currency (converted here at the rate of the exchange operation that follows them), the account's fees, the sweeps
// between DeGiro's cash and the flatex bank account (money of the trader either way, left out).
//
// The desk keeps one format, its own: the two files' columns side by side, a « Relevé » column telling the stock rows
// from the cash ones. A statement is turned into it when imported, the export is written in it, and the export is
// imported like any statement.
const SEPARATOR = ';';
const COMMA = ',';
// A dividend in a currency is converted at the exchange operation DeGiro books within this many days after it.
const FX_WINDOW_DAYS = 3;
const EXPORT_CAP = 100;
// The cash statement's own balance and the cash read from the operations part by more than this: a movement is
// missing from one of the files.
const CASH_TOLERANCE = 1;
// Below this, a line of shares is dust the broker left, not a position.
const DUST_QTY = 0.01;
const QTY_EPSILON = 0.001;
// Within a day: the shares bought before the tax on them, the tax before the sale, the sale before the dividend.
const ORDER: Record<TitresKind, number> = { buy: 0, tax: 1, sell: 2, dividend: 3, fee: 4, other: 5 };
const CURRENCY = 'EUR';
const STANDARD_HEADER = ['Date', 'Date valeur', 'Relevé', 'Opération', 'Valeur', 'Place', 'Quantité', 'Prix', 'Montant brut', 'Courtage', 'Montant net', 'Devise'];
const STOCK = 'Titres';
const CASH = 'Espèces';

// fee: a fee of the account itself (a market's connection, a custody fee, interest), on no stock.
type TitresKind = 'buy' | 'sell' | 'tax' | 'dividend' | 'fee' | 'other';
type TitresRow = { key: string; date: string; symbol: string; label: string; place: string; kind: TitresKind; qty: number; price: number; gross: number; fees: number; net: number };
type CashKind = 'deposit' | 'withdrawal' | 'other';
type CashRow = { key: string; date: string; valueDate: string | null; label: string; kind: CashKind; amount: number };
export type ParsedFile = { kind: 'titres' | 'cash' | 'standard' | 'unknown'; titres: TitresRow[]; cash: CashRow[] };
type StoredFile = { id: string; name: string; content: string; importedAt: number };
type Lot = { qty: number; costPerShare: number; date: string };

// Accents and case left out: « Prix d'éxé » and « Prix d'exe » are the same column.
const plain = (text: string) =>
  text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .trim();
// The cells of a line: a separator inside double quotes is text, as DeGiro writes its numbers (« 38,5850 »).
function cells(line: string, separator = SEPARATOR): string[] {
  const out: string[] = [];
  let cell = '';
  let quoted = false;
  for (const ch of line) {
    if (ch === '"') quoted = !quoted;
    else if (ch === separator && !quoted) {
      out.push(cell.trim());
      cell = '';
    } else cell += ch;
  }
  out.push(cell.trim());
  return out;
}
// « 1 234,56 » in the cash file, « 5257.5 » in the stock one, an empty cell for none: whichever of the comma and the
// point comes last is the decimal mark, the other groups thousands.
export function statementNumber(text: string | undefined): number | null {
  const digits = (text ?? '').replace(/[\s  ]/g, '');
  if (digits === '' || digits === '-') return null;
  const normalized = digits.lastIndexOf(',') > digits.lastIndexOf('.') ? digits.replace(/\./g, '').replace(',', '.') : digits.replace(/,/g, '');
  const value = Number(normalized);
  return Number.isFinite(value) ? value : null;
}
const number = statementNumber;
const cents = (value: number) => Math.round(value * 100) / 100;
// An operation on the securities themselves (a coupon detached, paid in rights, rights removed): bookkeeping, the
// dividend counting when it is cashed; left out without a word.
const isSecuritiesOperation = (label: string) => /\bost\b|sortie de titres/.test(plain(label));
// dd/MM/yyyy at Fortuneo, dd-MM-yyyy at DeGiro.
const isoDay = (text: string | undefined): string | null => {
  const match = /^(\d{2})[/-](\d{2})[/-](\d{4})$/.exec(text?.trim() ?? '');
  return match ? `${match[3]}-${match[2]}-${match[1]}` : null;
};
const daysApart = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / DAY_MS;
const frenchDay = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
const yearOf = (day: string) => Number(day.slice(0, 4));
const sum = (values: readonly number[]) => values.reduce((total, v) => total + v, 0);

// The columns by their names, wherever they are.
function columns(header: string, separator = SEPARATOR): Record<string, number> {
  const found: Record<string, number> = {};
  cells(plain(header), separator).forEach((name, index) => {
    found[name] = index;
  });
  return found;
}
// A column named exactly as wanted first (« valeur » is not « date valeur »), then one whose name holds the word.
const column = (names: Record<string, number>, ...wanted: string[]): number | null => {
  for (const w of wanted) if (names[w] !== undefined) return names[w]!;
  for (const [name, index] of Object.entries(names)) if (wanted.some((w) => name.includes(w))) return index;
  return null;
};

function titresKind(operation: string): TitresKind {
  if (operation.includes('achat')) return 'buy';
  if (operation.includes('vente')) return 'sell';
  if (operation.includes('taxe')) return 'tax';
  // « Encaissement de dividende » is money in; a detachment (OST) is bookkeeping on the ex-date.
  if (operation.includes('encaissement') || (operation.includes('dividende') && !operation.includes('ost'))) return 'dividend';
  return 'other';
}
// « Versement » at Fortuneo, « Dépôt flatex » at DeGiro; « Retrait » at both. DeGiro's « Processed Flatex Withdrawal »
// is money coming back from the bank account, not a withdrawal.
const cashKind = (label: string): CashKind => (/versement|depot|deposit/.test(label) ? 'deposit' : label.includes('retrait') ? 'withdrawal' : 'other');

// A row, whatever the file it came from: the same operation in two statements has one key. A stock row without a
// stock is a fee of the account.
type TitresFields = { date: string; symbol: string; label: string; place: string; qty: string | number | undefined; price: string | number | undefined; gross: string | number | undefined; fees: string | number | undefined; net: string | number | undefined; kind?: TitresKind };
const numberOf = (value: string | number | undefined) => (typeof value === 'number' ? value : number(value));
function titresRow(fields: TitresFields): TitresRow {
  const label = fields.label.trim();
  const symbol = fields.symbol.trim();
  const qty = numberOf(fields.qty) ?? 0;
  let kind = fields.kind ?? (symbol === '' ? 'fee' : titresKind(plain(label)));
  // A buy or a sale without its shares cannot be booked: kept as an operation to say.
  if ((kind === 'buy' || kind === 'sell') && !(qty > 0)) kind = 'other';
  const row = { date: fields.date, symbol, label, place: fields.place.trim(), kind, qty, price: numberOf(fields.price) ?? 0, gross: numberOf(fields.gross) ?? 0, fees: numberOf(fields.fees) ?? 0, net: numberOf(fields.net) ?? 0 };
  return { key: ['T', row.date, plain(row.symbol), plain(row.label), row.qty, row.price, row.gross, row.fees, row.net].join('|'), ...row };
}
function cashRow(fields: { date: string; valueDate: string | null; label: string; amount: number }): CashRow {
  const label = fields.label.trim();
  const amount = cents(fields.amount);
  return { key: ['C', fields.date, fields.valueDate ?? '', plain(label), amount].join('|'), date: fields.date, valueDate: fields.valueDate, label, kind: cashKind(plain(label)), amount };
}

// One file: which it is from its header, and its rows.
export function parseFortuneoFile(content: string): ParsedFile {
  const lines = content.replace(/^﻿/, '').split(/\r?\n/);
  // The header is the first line with something on it; its separator tells the broker with its words.
  const at = lines.findIndex((line) => line.trim() !== '');
  const header = at === -1 ? '' : plain(lines[at]!);
  const names = columns(header);
  const rows = lines.slice(at + 1).filter((line) => line.trim() !== '');
  if (header.includes('releve') && header.includes('montant net') && header.includes('date valeur')) {
    const date = column(names, 'date') ?? 0;
    const valueDate = column(names, 'date valeur') ?? 1;
    const kind = column(names, 'releve') ?? 2;
    const operation = column(names, 'operation') ?? 3;
    const symbol = column(names, 'valeur') ?? 4;
    const place = column(names, 'place') ?? 5;
    const qty = column(names, 'quantit') ?? 6;
    const price = column(names, 'prix') ?? 7;
    const gross = column(names, 'montant brut') ?? 8;
    const fees = column(names, 'courtage') ?? 9;
    const net = column(names, 'montant net') ?? 10;
    const titres: TitresRow[] = [];
    const cash: CashRow[] = [];
    for (const raw of rows) {
      const c = cells(raw);
      const day = isoDay(c[date]);
      if (!day) continue;
      if (plain(c[kind] ?? '') === plain(STOCK)) titres.push(titresRow({ date: day, symbol: c[symbol]!, label: c[operation] ?? '', place: c[place] ?? '', qty: c[qty], price: c[price], gross: c[gross], fees: c[fees], net: c[net] }));
      else if (plain(c[kind] ?? '') === plain(CASH)) cash.push(cashRow({ date: day, valueDate: isoDay(c[valueDate]), label: c[operation] ?? '', amount: number(c[net]) ?? 0 }));
    }
    return { kind: 'standard', titres, cash };
  }
  if (header.includes('qt') && header.includes('montant net')) {
    const symbol = column(names, 'libell') ?? 0;
    const operation = column(names, 'operation') ?? 1;
    const date = column(names, 'date') ?? 3;
    const qty = column(names, 'qt') ?? 4;
    const place = column(names, 'place') ?? 2;
    const price = column(names, 'prix') ?? 5;
    const gross = column(names, 'montant brut') ?? 6;
    const fees = column(names, 'courtage') ?? 7;
    const net = column(names, 'montant net') ?? 8;
    const titres = rows.flatMap((raw): TitresRow[] => {
      const c = cells(raw);
      const day = isoDay(c[date]);
      if (!day || !c[symbol]) return [];
      return [titresRow({ date: day, symbol: c[symbol]!, label: c[operation] ?? '', place: c[place] ?? '', qty: c[qty], price: c[price], gross: c[gross], fees: c[fees], net: c[net] })];
    });
    return { kind: 'titres', titres, cash: [] };
  }
  if (header.includes('date operation') && header.includes('date valeur')) {
    const date = column(names, 'date operation') ?? 0;
    const valueDate = column(names, 'date valeur') ?? 1;
    const label = column(names, 'libell') ?? 2;
    const debit = column(names, 'debit') ?? 3;
    const credit = column(names, 'credit') ?? 4;
    const cash = rows.flatMap((raw): CashRow[] => {
      const c = cells(raw);
      const day = isoDay(c[date]);
      return day ? [cashRow({ date: day, valueDate: isoDay(c[valueDate]), label: c[label] ?? '', amount: (number(c[credit]) ?? 0) - Math.abs(number(c[debit]) ?? 0) })] : [];
    });
    return { kind: 'cash', titres: [], cash };
  }
  const degiro = parseDegiroFile(lines, at);
  return degiro ?? { kind: 'unknown', titres: [], cash: [] };
}

// DeGiro's two files, told by their headers; null for neither.
const DEGIRO_SWEEP = /cash sweep|virement (depuis|vers) votre compte/;
const DEGIRO_FEE = /frais de connexion|frais de detention|frais de changement|stamp duty|interets debiteurs|flatex interest(?! income)/;
function parseDegiroFile(lines: readonly string[], at: number): ParsedFile | null {
  const header = at === -1 ? '' : plain(lines[at]!);
  const names = columns(header, COMMA);
  const rows = lines.slice(at + 1).filter((line) => line.trim() !== '').map((line) => cells(line, COMMA));
  if (header.includes('quantit') && header.includes('montant negocie')) {
    const date = column(names, 'date') ?? 0;
    const product = column(names, 'produit') ?? 2;
    const place = column(names, "lieu d'execution", 'place boursiere') ?? 5;
    const qty = column(names, 'quantit') ?? 6;
    const gross = column(names, 'montant eur') ?? 11;
    const autoFx = column(names, 'frais conversion') ?? 13;
    const brokerage = column(names, 'frais de courtage') ?? 14;
    const net = column(names, 'montant negocie') ?? 15;
    const titres = rows.flatMap((c): TitresRow[] => {
      const day = isoDay(c[date]);
      const shares = number(c[qty]);
      if (!day || !c[product] || !shares) return [];
      const amount = number(c[gross]) ?? 0;
      return [titresRow({ date: day, symbol: c[product]!, label: shares > 0 ? 'Achat' : 'Vente', place: c[place] ?? '', qty: Math.abs(shares), price: Math.abs(amount) / Math.abs(shares), gross: amount, fees: (number(c[brokerage]) ?? 0) + (number(c[autoFx]) ?? 0), net: number(c[net]) ?? 0 })];
    });
    return { kind: 'titres', titres, cash: [] };
  }
  if (header.includes('description') && header.includes('mouvements')) {
    const date = column(names, 'date') ?? 0;
    const valueDate = column(names, 'date de') ?? 2;
    const product = column(names, 'produit') ?? 3;
    const description = column(names, 'description') ?? 5;
    const fx = column(names, 'fx') ?? 6;
    const currency = column(names, 'mouvements') ?? 7;
    const amount = currency + 1;
    const read = rows.flatMap((c) => {
      const day = isoDay(c[date]);
      const value = number(c[amount]);
      return day && value !== null ? [{ day, valueDate: isoDay(c[valueDate]), product: c[product] ?? '', label: c[description] ?? '', text: plain(c[description] ?? ''), currency: c[currency] ?? '', value, fx: number(c[fx]) }] : [];
    });
    // The rate DeGiro converted a currency at, from the exchange operation it books within the days after.
    const rateOf = (currency: string, day: string) =>
      read.filter((r) => r.currency === currency && r.text.includes('change') && r.fx !== null && r.day >= day && daysApart(r.day, day) <= FX_WINDOW_DAYS).sort((a, b) => a.day.localeCompare(b.day))[0]?.fx ?? null;
    const inEuros = (r: (typeof read)[number]) => (r.currency === 'EUR' ? r.value : r.fx ? r.value / r.fx : ((rate) => (rate === null ? null : r.value / rate))(rateOf(r.currency, r.day)));
    const titres: TitresRow[] = [];
    const cash: CashRow[] = [];
    for (const r of read) {
      if (DEGIRO_SWEEP.test(r.text)) continue;
      if (r.text.includes('dividende')) {
        // The dividend and the tax withheld on it, in euros: left as an operation to say when no rate converts them.
        const euros = inEuros(r);
        titres.push(titresRow({ date: r.day, symbol: r.product, label: r.label, place: '', qty: 0, price: 0, gross: euros ?? r.value, fees: 0, net: euros ?? r.value, kind: euros === null ? 'other' : 'dividend' }));
      } else if (DEGIRO_FEE.test(r.text)) {
        const euros = inEuros(r);
        if (euros !== null) titres.push(titresRow({ date: r.day, symbol: '', label: r.label, place: '', qty: 0, price: 0, gross: euros, fees: 0, net: euros, kind: 'fee' }));
      }
      if (r.currency === 'EUR') cash.push(cashRow({ date: r.day, valueDate: r.valueDate, label: r.label, amount: r.value }));
    }
    return { kind: 'cash', titres, cash };
  }
  return null;
}

// What a file holds, as the page lists it: stock operations, the cash account (its dividends and fees with it, as
// DeGiro writes them), or both.
function kindOf(parsed: ParsedFile): FortuneoFile['kind'] {
  if (parsed.kind === 'unknown') return 'unknown';
  const traded = parsed.titres.some((row) => row.kind === 'buy' || row.kind === 'sell' || row.kind === 'tax');
  if (traded && parsed.cash.length > 0) return 'standard';
  if (traded) return 'titres';
  return parsed.cash.length > 0 ? 'cash' : parsed.titres.length > 0 ? 'titres' : parsed.kind;
}

// The rows of every file, a row found in an earlier file left out: two exports that overlap count each operation
// once, while two identical operations of one export both count.
function merged(files: readonly { parsed: ParsedFile }[]): { titres: TitresRow[]; cash: CashRow[] } {
  const seen = new Set<string>();
  const titres: TitresRow[] = [];
  const cash: CashRow[] = [];
  for (const { parsed } of files) {
    for (const row of parsed.titres) if (!seen.has(row.key)) titres.push(row);
    for (const row of parsed.cash) if (!seen.has(row.key)) cash.push(row);
    for (const row of [...parsed.titres, ...parsed.cash]) seen.add(row.key);
  }
  return { titres, cash };
}

const span = (days: readonly string[]) => ({ from: days.length ? days.reduce((a, b) => (a < b ? a : b)) : null, to: days.length ? days.reduce((a, b) => (a > b ? a : b)) : null });

// Rows in the desk's format: semicolons and a comma for the decimals, as French Excel reads; a byte order mark so
// that it reads the accents; by date, the stock rows of a day before its cash rows.
const csvNumber = (value: number | null) => (value === null ? '' : String(Math.round(value * 10_000) / 10_000).replace('.', ','));
const csvCell = (text: string) => (/[;"\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text);
export function toStandard(titres: readonly TitresRow[], cash: readonly CashRow[]): string {
  const rows = [
    ...titres.map((o) => ({ key: `${o.date}|0|${ORDER[o.kind]}`, cells: [frenchDay(o.date), '', STOCK, o.label, o.symbol, o.place, csvNumber(o.qty || null), csvNumber(o.price || null), csvNumber(o.gross), csvNumber(o.fees), csvNumber(o.net), CURRENCY] })),
    ...cash.map((c) => ({ key: `${c.date}|1|0`, cells: [frenchDay(c.date), c.valueDate ? frenchDay(c.valueDate) : '', CASH, c.label, '', '', '', '', '', '', csvNumber(c.amount), CURRENCY] })),
  ].sort((a, b) => a.key.localeCompare(b.key));
  const lines = [STANDARD_HEADER, ...rows.map((r) => r.cells)].map((cells) => cells.map(csvCell).join(SEPARATOR));
  return `﻿${lines.join('\r\n')}\r\n`;
}

// Every operation of every statement, once, in one CSV.
const EXPORT_NAME: Record<StatementBroker, string> = { fortuneo: 'PEA-Fortuneo', degiro: 'DeGiro' };
const BROKER_NAME: Record<StatementBroker, string> = { fortuneo: 'Fortuneo', degiro: 'DeGiro' };
export function operationsCsv(stored: readonly StoredFile[], broker: StatementBroker = 'fortuneo'): { name: string; body: string } {
  const { titres, cash } = merged(stored.map((file) => ({ parsed: parseFortuneoFile(file.content) })));
  const { from, to } = span([...titres.map((o) => o.date), ...cash.map((c) => c.date)]);
  return { name: `${EXPORT_NAME[broker]}-operations${from ? `-${from}` : ''}${to ? `-${to}` : ''}.csv`, body: toStandard(titres, cash) };
}

// A statement to import, against the ones kept: in the desk's format, with how many of its operations the desk does
// not have yet. Null for a file that is no statement.
export function prepareImport(stored: readonly StoredFile[], content: string): { kind: FortuneoFile['kind']; standard: string; rows: number; fresh: number } | null {
  const parsed = parseFortuneoFile(content);
  if (parsed.kind === 'unknown') return null;
  const known = merged(stored.map((file) => ({ parsed: parseFortuneoFile(file.content) })));
  const keys = new Set([...known.titres, ...known.cash].map((row) => row.key));
  const rows = [...parsed.titres, ...parsed.cash];
  return { kind: kindOf(parsed), standard: toStandard(parsed.titres, parsed.cash), rows: rows.length, fresh: rows.filter((row) => !keys.has(row.key)).length };
}

function tradeStats(trades: readonly FortuneoTrade[]): FortuneoStats {
  const wins = trades.filter((t) => t.pnl > 0).map((t) => t.pnl);
  const losses = trades.filter((t) => t.pnl < 0).map((t) => t.pnl);
  const mean = (values: readonly number[]) => (values.length ? sum(values) / values.length : null);
  const pnls = trades.map((t) => t.pnl);
  return {
    trades: trades.length,
    wins: wins.length,
    winRate: trades.length ? wins.length / trades.length : null,
    profitFactor: losses.length ? sum(wins) / -sum(losses) : null,
    averageWin: mean(wins),
    averageLoss: mean(losses),
    best: pnls.length ? Math.max(...pnls) : null,
    worst: pnls.length ? Math.min(...pnls) : null,
    averageDays: mean(trades.map((t) => (Date.parse(t.closedOn) - Date.parse(t.openedOn)) / DAY_MS)),
  };
}

// What the statements say of the PEA: each sale matched with the shares bought first (first in, first out), at their
// cost with the brokerage and the tax; the dividends cashed; the deposits and withdrawals; the positions left, at
// cost. No market price: the positions are read at what they cost.
export function fortuneoReport(stored: readonly StoredFile[], broker: StatementBroker = 'fortuneo'): FortuneoReport {
  const files = stored.map((file) => ({ file, parsed: parseFortuneoFile(file.content), kind: kindOf(parseFortuneoFile(file.content)) }));
  const { titres, cash } = merged(files);
  const ops = titres.toSorted((a, b) => a.date.localeCompare(b.date) || ORDER[a.kind] - ORDER[b.kind]);
  const years = [...new Set([...ops.map((o) => yearOf(o.date)), ...cash.map((c) => yearOf(c.date))])].sort((a, b) => a - b);

  const lots = new Map<string, Lot[]>();
  const trades: FortuneoTrade[] = [];
  const dividends = new Map<number, number>();
  const fees = new Map<number, number>();
  const bounds = new Map<number, { start: number; end: number }>();
  let unmatched = 0;
  const ignored = new Map<string, number>();
  const bookValue = () => sum([...lots.values()].flatMap((held) => held.map((lot) => lot.qty * lot.costPerShare)));
  const addTo = (map: Map<number, number>, year: number, amount: number) => map.set(year, (map.get(year) ?? 0) + amount);

  const apply = (op: TitresRow) => {
    const year = yearOf(op.date);
    const held = lots.get(op.symbol) ?? [];
    switch (op.kind) {
      case 'buy': {
        addTo(fees, year, Math.abs(op.fees));
        held.push({ qty: op.qty, costPerShare: op.net !== 0 ? Math.abs(op.net) / op.qty : op.price, date: op.date });
        lots.set(op.symbol, held);
        return;
      }
      case 'tax': {
        addTo(fees, year, Math.abs(op.net));
        const last = held.at(-1);
        if (last) last.costPerShare += Math.abs(op.net) / last.qty;
        return;
      }
      case 'sell': {
        addTo(fees, year, Math.abs(op.fees));
        if (sum(held.map((lot) => lot.qty)) < op.qty - QTY_EPSILON) {
          unmatched += 1;
          return;
        }
        let remaining = op.qty;
        let cost = 0;
        const openedOn = held[0]!.date;
        while (remaining > QTY_EPSILON && held.length > 0) {
          const lot = held[0]!;
          const taken = Math.min(lot.qty, remaining);
          cost += taken * lot.costPerShare;
          lot.qty -= taken;
          remaining -= taken;
          if (lot.qty <= QTY_EPSILON) held.shift();
        }
        const proceeds = Math.max(op.net, 0);
        trades.push({ symbol: op.symbol, openedOn, closedOn: op.date, qty: op.qty, cost, proceeds, pnl: proceeds - cost });
        return;
      }
      case 'dividend':
        addTo(dividends, year, op.net);
        return;
      case 'fee':
        addTo(fees, year, Math.abs(op.net));
        return;
      case 'other':
        ignored.set(op.label, (ignored.get(op.label) ?? 0) + 1);
    }
  };
  // Replayed year by year, the book's value read at each one's start and end.
  let index = 0;
  for (const year of years) {
    const start = bookValue();
    while (index < ops.length && yearOf(ops[index]!.date) <= year) apply(ops[index++]!);
    bounds.set(year, { start, end: bookValue() });
  }

  const yearRows: FortuneoYear[] = years.map((year) => {
    const inYear = cash.filter((c) => yearOf(c.date) === year);
    const deposits = sum(inYear.filter((c) => c.kind === 'deposit').map((c) => c.amount));
    const withdrawals = sum(inYear.filter((c) => c.kind === 'withdrawal').map((c) => -c.amount));
    const realized = sum(trades.filter((t) => yearOf(t.closedOn) === year).map((t) => t.pnl));
    const net = realized + (dividends.get(year) ?? 0);
    const { start, end } = bounds.get(year)!;
    const engaged = start + deposits;
    return { year, start, end, deposits, withdrawals, realized, dividends: dividends.get(year) ?? 0, fees: fees.get(year) ?? 0, net, simple: engaged > 0 ? net / engaged : null };
  });
  const positions: FortuneoPosition[] = [...lots]
    .flatMap(([symbol, held]): FortuneoPosition[] => {
      const qty = sum(held.map((lot) => lot.qty));
      if (qty < DUST_QTY) return [];
      const cost = sum(held.map((lot) => lot.qty * lot.costPerShare));
      return [{ symbol, qty, avgCost: cost / qty, cost, since: held[0]!.date }];
    })
    .sort((a, b) => b.cost - a.cost);

  // The cash: what came in and out, and what the stock operations took and brought. At Fortuneo the cash statement's
  // own balance checks it; at DeGiro the account file is the cash, its euro rows (the exchange operations carry the
  // trades in other currencies, at their own rates).
  const flows = sum(cash.filter((c) => c.kind !== 'other').map((c) => c.amount));
  const movements = sum(ops.filter((o) => o.kind !== 'other').map((o) => o.net));
  const statementBalance = cash.length > 0 ? sum(cash.map((c) => c.amount)) : null;
  const cashNow = cash.length === 0 ? null : broker === 'degiro' ? statementBalance : flows + movements;
  // A Fortuneo export of exactly the cap is cut; it is said while nothing of its kind goes on after its last row:
  // another export covering the rest makes it whole.
  const lastDay = (f: (typeof files)[number]) => span([...f.parsed.titres, ...f.parsed.cash].map((row) => row.date)).to;
  const cut = broker === 'fortuneo' ? files.filter((f) => (f.kind === 'titres' || f.kind === 'cash') && f.parsed.titres.length + f.parsed.cash.length === EXPORT_CAP) : [];
  const stillCut = cut.filter((f) => !files.some((other) => other !== f && other.kind === f.kind && (lastDay(other) ?? '') > (lastDay(f) ?? '')));
  const warnings = [
    ...stillCut.map((f) => t("{name} : {cap} lignes exactement, Fortuneo coupe sans doute l'export là. Exporte la suite par périodes plus courtes, elles peuvent se chevaucher.", { name: f.file.name, cap: EXPORT_CAP })),
    ...(broker === 'fortuneo' && statementBalance !== null && cashNow !== null && Math.abs(statementBalance - cashNow) > CASH_TOLERANCE
      ? [t("Relevé espèces incomplet : son solde ({balance}) ne rejoint pas les versements et les opérations sur titres ({expected}). Les versements et les espèces ne sont sûrs qu'avec le relevé espèces entier.", { balance: formatMoney(statementBalance, CURRENCY), expected: formatMoney(cashNow, CURRENCY) })]
      : []),
    ...(unmatched > 0 ? [t('{count} vente sans achat connu : relevé titres incomplet ?', { count: unmatched })] : []),
    ...[...ignored].filter(([label]) => !isSecuritiesOperation(label)).map(([label, n]) => t('{n} × « {label} » : opération non comptée.', { n, label })),
    ...files.filter((f) => f.kind === 'unknown').map((f) => t('{name} : pas un relevé {broker}.', { name: f.file.name, broker: BROKER_NAME[broker] })),
  ];
  const all = [...ops.map((o) => o.date), ...cash.map((c) => c.date)];
  return {
    currency: CURRENCY,
    files: files.map(({ file, parsed, kind }) => {
      const days = [...parsed.titres, ...parsed.cash].map((row) => row.date);
      return { id: file.id, name: file.name, importedAt: file.importedAt, kind, rows: days.length, ...span(days) };
    }),
    ...span(all),
    operations: all.length,
    cash: cashNow,
    invested: sum(positions.map((p) => p.cost)),
    totals: {
      deposits: sum(yearRows.map((y) => y.deposits)),
      withdrawals: sum(yearRows.map((y) => y.withdrawals)),
      realized: sum(trades.map((t) => t.pnl)),
      dividends: sum([...dividends.values()]),
      fees: sum([...fees.values()]),
      net: sum(trades.map((t) => t.pnl)) + sum([...dividends.values()]),
    },
    years: yearRows,
    positions,
    trades: trades.toSorted((a, b) => b.closedOn.localeCompare(a.closedOn)),
    stats: tradeStats(trades),
    warnings,
  };
}
