import { listingSymbol, type AccountDay } from '../../../shared/schemas.ts';
import { brokerExecution, type BrokerExecution } from '../broker/gateway.ts';
import { zonedTime } from '../../../shared/time.ts';
import { t } from '../../../shared/i18n.ts';

// IBKR's Flex Web Service, read as plain text: its answers are flat XML, one element per row with the values in
// attributes. ponytail: regular expressions, not an XML parser; one is warranted if a section ever nests values.

// code: IBKR's own error number, null when the answer holds none.
type FlexAnswer = { status: 'ok'; reference: string } | { status: 'pending' } | { status: 'failed'; code: string | null; message: string };

// Generation still running: ask again shortly.
const IN_PROGRESS = '1019';
// ponytail: Flex times read as US Eastern, IBKR's statement default; an account set to another zone would shift them.
const FLEX_ZONE = 'America/New_York';
const digits = (text: string, from: number, to: number) => Number(text.slice(from, to));
// 20261105;103015: a date and a time of FLEX_ZONE.
const flexTime = (date: string, time: string) =>
  zonedTime(FLEX_ZONE, digits(date, 0, 4), digits(date, 4, 6), digits(date, 6, 8), digits(time, 0, 2), digits(time, 2, 4), digits(time, 4, 6));
const ROW = (name: string) => new RegExp(`<${name}\\b([^>]*?)\\/?>`, 'g');
const ATTRIBUTE = /(\w+)="([^"]*)"/g;
const tag = (xml: string, name: string) => xml.match(new RegExp(`<${name}>([^<]*)</${name}>`))?.[1]?.trim() ?? null;

const rows = (xml: string, name: string) =>
  [...xml.matchAll(ROW(name))].map((match) => Object.fromEntries([...match[1]!.matchAll(ATTRIBUTE)].map(([, key, value]) => [key!, value!])));

// yyyyMMdd, the Flex default, or yyyy-MM-dd; a time after a semicolon is dropped.
function isoDay(value: string | undefined): string {
  const date = value?.split(';')[0]?.trim() ?? '';
  if (/^\d{8}$/.test(date)) return `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6)}`;
  if (/^\d{4}-\d{2}-\d{2}$/.test(date)) return date;
  throw new Error(t('Date « {date} » illisible : règle le format de date du rapport Flex sur yyyyMMdd.', { date }));
}

// The answer to SendRequest or to a GetStatement still in progress.
export function readAnswer(xml: string): FlexAnswer {
  const status = tag(xml, 'Status');
  const reference = tag(xml, 'ReferenceCode');
  if (status === 'Success' && reference) return { status: 'ok', reference };
  const code = tag(xml, 'ErrorCode');
  if (code === IN_PROGRESS) return { status: 'pending' };
  return { status: 'failed', code, message: tag(xml, 'ErrorMessage') ?? t('réponse inattendue du service Flex') };
}

// The accounts a statement covers, as IBKR names them.
export const statementAccounts = (xml: string): string[] => rows(xml, 'FlexStatement').flatMap((s) => (s.accountId ? [s.accountId] : []));

// The cash transactions that are neither a deposit nor a trade: what the account earns or pays on its own. IBKR's
// types, as the Flex statement names them; a type not listed is left out and said in the log once it shows.
const DEPOSIT = 'Deposits/Withdrawals';
const OTHER_CASH: ReadonlySet<string> = new Set(['Broker Interest Paid', 'Broker Interest Received', 'Dividends', 'Payment In Lieu Of Dividends', 'Withholding Tax', 'Other Fees', 'Broker Fees', 'Bond Interest Received', 'Bond Interest Paid']);
// Booked per trade, already in the trades' commissions: not counted again.
const TRADE_CASH: ReadonlySet<string> = new Set(['Commissions', 'Commission Adjustments']);

// The account's value each day, from the section the Client Portal names Net Asset Value (NAV) Summary in Base and the
// report EquitySummaryInBase, with the cash moves of the Cash
// Transactions section on the day they were made: the deposits and withdrawals apart from the rest.
export function readStatement(xml: string, unknownType: (type: string) => void = () => undefined): AccountDay[] {
  const equity = rows(xml, 'EquitySummaryByReportDateInBase');
  // The section there but empty: days before the account opened.
  if (equity.length === 0 && !xml.includes('<EquitySummaryInBase')) throw new Error(t('Le rapport Flex n’a pas la section Net Asset Value (NAV) Summary in Base : ajoute-la à la requête.'));
  const flows = new Map<string, number>();
  const other = new Map<string, number>();
  for (const cash of rows(xml, 'CashTransaction')) {
    // Both levels ticked in the query: the sum repeats the moves already listed one by one.
    if (cash.levelOfDetail === 'SUMMARY') continue;
    const type = cash.type ?? '';
    const into = type === DEPOSIT ? flows : OTHER_CASH.has(type) ? other : null;
    if (!into) {
      if (!TRADE_CASH.has(type)) unknownType(type);
      continue;
    }
    const day = isoDay(cash.reportDate ?? cash.dateTime);
    // An empty attribute would read as 0 and wipe the amount: no rate is 1.
    into.set(day, (into.get(day) ?? 0) + Number(cash.amount) * (Number(cash.fxRateToBase) || 1));
  }
  return equity
    .map((row) => ({ day: isoDay(row.reportDate), nav: Number(row.total), flows: 0, other: 0 }))
    .filter((d) => Number.isFinite(d.nav))
    .map((d) => ({ ...d, flows: flows.get(d.day) ?? 0, other: other.get(d.day) ?? 0 }))
    .sort((a, b) => a.day.localeCompare(b.day));
}

// A London trade priced in pence: its proceeds, in pounds, a hundredth of its shares times its price.
const PENCE = 100;
const inPence = (t: Record<string, string>, qty: number, price: number) => t.currency === 'GBP' && Math.abs(Number(t.proceeds)) * (PENCE / 2) < qty * price;

// The account's fills, from the Trades section at the Execution level: the same ones the engine records from the
// broker's day, under the same execution ids, so each is kept once. Shares only, as for the live fills, named and
// priced as the desk names and prices them (VOD.GBP, in pence). ponytail: a London stock the statement prices in
// pounds stays in pounds, its fills before the desk's not matched with the desk's own in pence.
export function readExecutions(xml: string): BrokerExecution[] {
  return rows(xml, 'Trade').flatMap((t) => {
    const [date, time] = (t.dateTime ?? '').split(';');
    const fx = Number(t.fxRateToBase);
    const qty = Math.abs(Number(t.quantity));
    const price = Number(t.tradePrice);
    const pence = inPence(t, qty, price);
    // IBKR writes the commission as a negative amount, in the trade's currency or the base one.
    const fee = Math.abs(Number(t.ibCommission));
    return brokerExecution({
      execId: t.ibExecID,
      permId: Number(t.ibOrderID) || 0,
      orderRef: t.orderReference,
      symbol: t.symbol && t.currency ? listingSymbol(t.symbol, t.currency) : t.symbol,
      currency: pence ? 'GBX' : t.currency,
      side: t.buySell === 'BUY' || t.buySell === 'SELL' ? t.buySell : null,
      qty,
      price,
      executedAt: /^\d{8}$/.test(date ?? '') && /^\d{6}$/.test(time ?? '') ? flexTime(date!, time!) : null,
      fxToBase: pence ? fx / PENCE : fx,
      commission: Number.isFinite(fee) ? fee * (t.ibCommissionCurrency === t.currency ? fx : 1) : null,
      stock: t.levelOfDetail === 'EXECUTION' && t.assetCategory === 'STK',
    });
  });
}
