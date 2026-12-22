import { describe, expect, it } from 'vitest';
import { fortuneoReport, operationsCsv, parseFortuneoFile, prepareImport, statementNumber } from './fortuneo-statement.ts';

// As Fortuneo exports them: newest first, French numbers, the tax on its own row, a dividend without shares.
const TITRES = [
  "libellé;Opération;Place;Date;Qté;Prix d'éxé;Montant brut;Courtage;Montant net;Devise",
  'TESTCO;Vente comptant;PAR;01/09/2026;4;150,00;600,00;-2,00;598,00;EUR',
  'TESTCO;Encaissement de dividende;PAR;01/06/2026;;;20,00;0,00;20,00;EUR',
  'TESTCO;Détachement de dividende OST;PAR;28/05/2026;;;;;;EUR',
  'TESTCO;Taxe sur transactions financieres;PAR;05/01/2026;10;;-3,00;0,00;-3,00;EUR',
  'TESTCO;Achat comptant;PAR;05/01/2026;10;100,00;-1 000,00;-2,00;-1 002,00;EUR',
  'OTHER;Achat comptant;PAR;10/03/2025;5;40,00;-200,00;-1,00;-201,00;EUR',
].join('\r\n');
// The cash account, every movement of the stock file among its rows.
const CASH = [
  'Date opération;Date valeur;libellé;Débit;Crédit',
  '01/12/2026;01/12/2026;Retrait especes;-1000,00;',
  '01/09/2026;03/09/2026;vente 4 testco;;598,00',
  '01/06/2026;01/06/2026;dividende 10 testco;;20,00',
  '07/03/2026;06/03/2026;taxe transac finan;-3,00;',
  '05/01/2026;07/01/2026;achat 10 testco;-1002,00;',
  '02/01/2026;02/01/2026;Versement especes;;5000,00',
].join('\n');
const file = (id: string, content: string, name = `${id}.csv`) => ({ id, name, content, importedAt: 1 });

describe('Fortuneo statements', () => {
  it('reads the numbers of both files: a comma or a point as the decimal mark, thousands grouped either way', () => {
    expect(statementNumber('1 234,56')).toBe(1234.56);
    expect(statementNumber('-1\u202f002,00')).toBe(-1002);
    expect(statementNumber('5257.5')).toBe(5257.5);
    expect(statementNumber('1,234.56')).toBe(1234.56);
    expect(statementNumber('1.234,56')).toBe(1234.56);
    expect(statementNumber('')).toBeNull();
    expect(statementNumber(undefined)).toBeNull();
  });

  it('tells the two files apart by their header, wherever the columns are, and ignores what is neither', () => {
    expect(parseFortuneoFile(`﻿${TITRES}`)).toMatchObject({ kind: 'titres', titres: expect.any(Array) });
    expect(parseFortuneoFile(TITRES).titres.map((r) => r.kind)).toEqual(['sell', 'dividend', 'other', 'tax', 'buy', 'buy']);
    // The columns moved: read by their names.
    const moved = ["Date;Opération;libellé;Qté;Prix d'exe;Montant brut;Courtage;Montant net;Devise", '05/01/2026;Achat comptant;TESTCO;10;100,00;-1000,00;-2,00;-1002,00;EUR'].join('\n');
    expect(parseFortuneoFile(moved).titres[0]).toMatchObject({ symbol: 'TESTCO', kind: 'buy', qty: 10, net: -1002, date: '2026-01-05' });
    expect(parseFortuneoFile(CASH)).toMatchObject({ kind: 'cash' });
    expect(parseFortuneoFile(CASH).cash.map((r) => [r.kind, r.amount])).toEqual([['withdrawal', -1000], ['other', 598], ['other', 20], ['other', -3], ['other', -1002], ['deposit', 5000]]);
    expect(parseFortuneoFile('a,b,c\n1,2,3').kind).toBe('unknown');
  });

  it('matches each sale with the shares bought first, at their cost with brokerage and tax, and reads the years', () => {
    const report = fortuneoReport([file('t', TITRES), file('c', CASH)]);
    // 1 002 paid plus 3 of tax, over 10 shares: 100,50 a share; 4 sold for 598 net.
    expect(report.trades).toEqual([{ symbol: 'TESTCO', openedOn: '2026-01-05', closedOn: '2026-09-01', qty: 4, cost: 402, proceeds: 598, pnl: 196 }]);
    expect(report.positions).toEqual([
      { symbol: 'TESTCO', qty: 6, avgCost: 100.5, cost: 603, since: '2026-01-05' },
      { symbol: 'OTHER', qty: 5, avgCost: 40.2, cost: 201, since: '2025-03-10' },
    ]);
    expect(report.years).toEqual([
      { year: 2025, start: 0, end: 201, deposits: 0, withdrawals: 0, realized: 0, dividends: 0, fees: 1, net: 0, simple: null },
      { year: 2026, start: 201, end: 804, deposits: 5000, withdrawals: 1000, realized: 196, dividends: 20, fees: 7, net: 216, simple: 216 / 5201 },
    ]);
    expect(report.totals).toEqual({ deposits: 5000, withdrawals: 1000, realized: 196, dividends: 20, fees: 8, net: 216 });
    // Deposits less the withdrawal, less what the purchases and the tax took, plus the sale and the dividend.
    expect(report.cash).toBe(5000 - 1000 - 1002 - 3 + 598 + 20 - 201);
    expect(report.invested).toBe(804);
    expect(report).toMatchObject({ from: '2025-03-10', to: '2026-12-01', operations: 12, currency: 'EUR' });
    expect(report.stats).toMatchObject({ trades: 1, wins: 1, winRate: 1, profitFactor: null, averageWin: 196, averageLoss: null, best: 196, worst: 196, averageDays: 239 });
    // The OST detachment is left out without a word; the OTHER purchase is not in the cash file, which is said.
    expect(report.warnings.map((w) => w.replace(/[\u00a0\u202f]/g, ' '))).toEqual([
      "Relevé espèces incomplet : son solde (3 613 €) ne rejoint pas les versements et les opérations sur titres (3 412 €). Les versements et les espèces ne sont sûrs qu'avec le relevé espèces entier.",
    ]);
    expect(report.files).toMatchObject([
      { id: 't', kind: 'titres', rows: 6, from: '2025-03-10', to: '2026-09-01' },
      { id: 'c', kind: 'cash', rows: 6, from: '2026-01-02', to: '2026-12-01' },
    ]);
  });

  it('reads its own format back, the same rows, and knows what an import would bring', () => {
    const stored = [file('t', TITRES), file('c', CASH)];
    const { body } = operationsCsv(stored);
    const again = parseFortuneoFile(body);
    expect(again.kind).toBe('standard');
    expect(again.titres.map((r) => r.key).sort()).toEqual(parseFortuneoFile(TITRES).titres.map((r) => r.key).sort());
    expect(again.cash.map((r) => r.key).sort()).toEqual(parseFortuneoFile(CASH).cash.map((r) => r.key).sort());
    expect(fortuneoReport([file('x', body)]).totals).toEqual(fortuneoReport(stored).totals);
    // The export imported again brings nothing; a stock file written differently (spaces, a comma) brings nothing either.
    expect(prepareImport(stored, body)).toMatchObject({ kind: 'standard', rows: 12, fresh: 0 });
    const spaced = TITRES.replace('TESTCO;Vente comptant;PAR;01/09/2026;4;150,00', 'TESTCO;Vente comptant     ;PAR;01/09/2026;4.0;150.0');
    expect(prepareImport(stored, spaced)).toMatchObject({ kind: 'titres', rows: 6, fresh: 0 });
    expect(prepareImport([file('t', TITRES)], CASH)).toMatchObject({ kind: 'cash', rows: 6, fresh: 6 });
    expect(prepareImport([], 'a,b\n1,2')).toBeNull();
    // What the desk keeps of a Fortuneo file: its own format, the same rows.
    expect(prepareImport([], TITRES)!.standard.split('\r\n')[0]).toBe('\uFEFFDate;Date valeur;Relevé;Opération;Valeur;Place;Quantité;Prix;Montant brut;Courtage;Montant net;Devise');
  });

  it('counts an operation once across two exports that overlap, twice when one export holds it twice', () => {
    const buy = 'TESTCO;Achat comptant;PAR;05/01/2026;10;100,00;-1000,00;-2,00;-1002,00;EUR';
    const header = TITRES.split('\r\n')[0]!;
    const first = [header, buy].join('\n');
    const second = [header, buy, 'TESTCO;Vente comptant;PAR;01/02/2026;10;110,00;1100,00;-2,00;1098,00;EUR'].join('\n');
    expect(fortuneoReport([file('a', first), file('b', second)]).trades).toMatchObject([{ qty: 10, cost: 1002, pnl: 96 }]);
    expect(fortuneoReport([file('a', [header, buy, buy].join('\n'))]).positions).toMatchObject([{ qty: 20 }]);
  });

  it('says a file of exactly 100 lines, cut by Fortuneo; without a cash statement, no cash and no deposits', () => {
    const header = 'Date opération;Date valeur;libellé;Débit;Crédit';
    const cut = [header, ...Array.from({ length: 100 }, (_, i) => `${String((i % 28) + 1).padStart(2, '0')}/01/2026;01/01/2026;versement;;10,00`)].join('\n');
    const report = fortuneoReport([file('cut', cut, 'HistoriqueOperationsBourse.csv')]);
    expect(report.warnings).toEqual(["HistoriqueOperationsBourse.csv : 100 lignes exactement, Fortuneo coupe sans doute l'export là. Exporte la suite par périodes plus courtes, elles peuvent se chevaucher."]);
    expect(report.cash).toBe(1000);
    // Another export going on after the cut: the file is whole again.
    const rest = [header, '05/02/2026;05/02/2026;versement;;10,00'].join('\n');
    expect(fortuneoReport([file('cut', cut, 'HistoriqueOperationsBourse.csv'), file('rest', rest)])).toMatchObject({ cash: 1010, warnings: [] });
    expect(fortuneoReport([file('t', TITRES)])).toMatchObject({ cash: null, totals: { deposits: 0 }, warnings: [] });
  });

  it('writes every operation once in one CSV, by date, the two files side by side, in French for Excel', () => {
    const header = TITRES.split('\r\n')[0]!;
    const twice = [header, 'TESTCO;Achat comptant;PAR;05/01/2026;10;100,00;-1 000,00;-2,00;-1 002,00;EUR'].join('\n');
    const { name, body } = operationsCsv([file('t', TITRES), file('c', CASH), file('again', twice)]);
    expect(name).toBe('PEA-Fortuneo-operations-2025-03-10-2026-12-01.csv');
    const lines = body.split('\r\n');
    expect(lines[0]).toBe('\uFEFFDate;Date valeur;Relevé;Opération;Valeur;Place;Quantité;Prix;Montant brut;Courtage;Montant net;Devise');
    // The 6 stock rows and the 6 cash rows, the purchase of the third file already there.
    expect(lines).toHaveLength(1 + 12 + 1);
    expect(lines[1]).toBe('10/03/2025;;Titres;Achat comptant;OTHER;PAR;5;40;-200;-1;-201;EUR');
    expect(lines[2]).toBe('02/01/2026;02/01/2026;Espèces;Versement especes;;;;;;;5000;EUR');
    // The same day: the shares bought before the tax on them, then the cash account.
    expect(lines.slice(3, 6)).toEqual([
      '05/01/2026;;Titres;Achat comptant;TESTCO;PAR;10;100;-1000;-2;-1002;EUR',
      '05/01/2026;;Titres;Taxe sur transactions financieres;TESTCO;PAR;10;;-3;0;-3;EUR',
      '05/01/2026;07/01/2026;Espèces;achat 10 testco;;;;;;;-1002;EUR',
    ]);
    expect(lines.at(-2)).toBe('01/12/2026;01/12/2026;Espèces;Retrait especes;;;;;;;-1000;EUR');
    expect(operationsCsv([]).body).toBe('\uFEFF' + lines[0]!.slice(1) + '\r\n');
  });

  it('leaves out a sale of shares it never saw bought, and says so; reads nothing from an unknown file', () => {
    const header = TITRES.split('\r\n')[0]!;
    const sale = [header, 'TESTCO;Vente comptant;PAR;01/02/2026;10;110,00;1100,00;-2,00;1098,00;EUR'].join('\n');
    const report = fortuneoReport([file('s', sale), file('x', 'nope', 'notes.txt')]);
    expect(report.trades).toEqual([]);
    expect(report.warnings).toEqual(['1 vente sans achat connu : relevé titres incomplet ?', 'notes.txt : pas un relevé Fortuneo.']);
    expect(report.totals.fees).toBe(2);
    expect(fortuneoReport([])).toMatchObject({ files: [], years: [], trades: [], positions: [], cash: null, operations: 0, from: null, to: null });
  });

  // DeGiro's two files, as it writes them: commas, numbers quoted, newest first, a dividend in dollars with the exchange
  // operation that converts it, a fee of the account, a sweep to the bank left out.
  const DEGIRO_TRANSACTIONS = [
    "Date,Heure,Produit,Code ISIN,Place boursière sectionnée,Lieu d'exécution,Quantité,Cours,,Montant devise locale,,Montant EUR,Taux de change,Frais conversion AutoFX,Frais de courtage et/ou de parties,Montant négocié EUR,ID Ordre,",
    '16-10-2026,15:31,TESTCO MINES,CA0000000001,NSY,CDED,-50,"36,0000",USD,"1800,00",USD,"1500,00","1,2000","-3,75","-2,00","1494,25",,o3',
    '03-09-2026,16:26,TESTCO MINES,CA0000000001,NSY,CDED,50,"30,0000",USD,"-1500,00",USD,"-1250,00","1,2000","-3,10","-2,00","-1255,10",,o2',
    '13-08-2026,10:00,TESTCO ETP,GB0000000001,XET,XETA,-10,"100,0000",EUR,"1000,00",EUR,"1000,00",,"0,00","-3,00","997,00",,o1',
  ].join('\n');
  const DEGIRO_ACCOUNT = [
    'Date,Heure,Date de,Produit,Code ISIN,Description,FX,Mouvements,,Solde,,ID Ordre',
    '15-11-2026,12:03,15-11-2026,,,Retrait instantané SEPA,,EUR,"-4500,00",EUR,"0,00",',
    '02-09-2026,10:00,01-09-2026,,,Operation de change - Crédit,,EUR,"4,25",EUR,"5,00",',
    '02-09-2026,10:00,01-09-2026,,,Opération de change - Débit,"1,2000",USD,"-5,10",USD,"0,00",',
    '31-08-2026,10:00,29-08-2026,TESTCO MINES,CA0000000001,Dividende,,USD,"6,00",USD,"5,10",',
    '31-08-2026,10:00,29-08-2026,TESTCO MINES,CA0000000001,Impôts sur dividende,,USD,"-0,90",USD,"-0,90",',
    '04-08-2026,10:00,04-08-2026,,,Frais de connexion aux places boursières 2026 (NSY),,EUR,"-2,50",EUR,"0,75",',
    '02-06-2026,10:00,02-06-2026,,,Degiro Cash Sweep Transfer,,EUR,"1000,00",EUR,"3,25",',
    '02-06-2026,10:00,02-06-2026,,,Virement depuis votre Compte Espèces à la flatexDEGIRO Bank: 1 000,00 EUR,,,,EUR,"3,25",',
    '03-01-2026,10:00,03-01-2026,,,Dépôt flatex,,EUR,"5000,00",EUR,"5000,00",',
  ].join('\n');

  it("reads DeGiro's transactions in euros all in, and its account: deposits, withdrawals, dividends converted, the fees of the account, the sweeps left out", () => {
    const transactions = parseFortuneoFile(DEGIRO_TRANSACTIONS);
    expect(transactions.kind).toBe('titres');
    expect(transactions.titres.map((r) => [r.date, r.kind, r.symbol, r.qty, r.gross, r.fees, r.net])).toEqual([
      ['2026-10-16', 'sell', 'TESTCO MINES', 50, 1500, -5.75, 1494.25],
      ['2026-09-03', 'buy', 'TESTCO MINES', 50, -1250, -5.1, -1255.1],
      ['2026-08-13', 'sell', 'TESTCO ETP', 10, 1000, -3, 997],
    ]);
    // The price in euros a share, as the amounts are.
    expect(transactions.titres[1]!.price).toBeCloseTo(1250 / 50);
    const account = parseFortuneoFile(DEGIRO_ACCOUNT);
    expect(account.kind).toBe('cash');
    // 6 $ less 0,90 $ of tax, at the 1,2 of the exchange operation two days later: 4,25 €.
    expect(account.titres.map((r) => [r.date, r.kind, r.symbol, Math.round(r.net * 100) / 100])).toEqual([
      ['2026-08-31', 'dividend', 'TESTCO MINES', 5],
      ['2026-08-31', 'dividend', 'TESTCO MINES', -0.75],
      ['2026-08-04', 'fee', '', -2.5],
    ]);
    expect(account.cash.map((r) => [r.date, r.kind, r.amount])).toEqual([
      ['2026-11-15', 'withdrawal', -4500],
      ['2026-09-02', 'other', 4.25],
      ['2026-08-04', 'other', -2.5],
      ['2026-01-03', 'deposit', 5000],
    ]);
    const report = fortuneoReport([file('t', DEGIRO_TRANSACTIONS), file('a', DEGIRO_ACCOUNT)], 'degiro');
    expect(report.trades.map((t) => [t.symbol, t.qty, Math.round(t.pnl * 100) / 100])).toEqual([['TESTCO MINES', 50, 239.15]]);
    expect(report.totals).toMatchObject({ deposits: 5000, withdrawals: 4500, fees: 16.35 });
    expect(report.totals.dividends).toBeCloseTo(4.25, 2);
    // The cash is the account's euro rows; no word on a cut file nor on the balance, DeGiro's files are whole.
    expect(report.cash).toBeCloseTo(-4500 + 4.25 - 2.5 + 5000, 2);
    expect(report.warnings).toEqual(["1 vente sans achat connu : relevé titres incomplet ?"]);
    expect(operationsCsv([file('t', DEGIRO_TRANSACTIONS)], 'degiro').name).toBe('DeGiro-operations-2026-08-13-2026-10-16.csv');
    // Its own format back, by date: the fee row has no stock, and stays a fee.
    const again = parseFortuneoFile(operationsCsv([file('a', DEGIRO_ACCOUNT)], 'degiro').body);
    expect(again.titres.map((r) => r.kind)).toEqual(['fee', 'dividend', 'dividend']);
  });
});
