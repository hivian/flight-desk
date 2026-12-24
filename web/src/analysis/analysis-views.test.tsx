// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Account, FortuneoReport } from '../../../shared/schemas.ts';
import { AccountNow } from './AccountNow.tsx';
import { StatementsView } from './StatementsView.tsx';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const plain = (text: string | null) => (text ?? '').replace(/\s/g, ' ');

describe('analysis views', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("says the account now: its value, the cash borrowed on margin, the leverage, the margins, and a dash for what IBKR has not sent", () => {
    const account = {
      baseCurrency: 'EUR', nav: 100_000, grossPositionValue: 150_000, marginCushion: 0.3,
      balances: { cash: -50_000, unrealizedPnl: 1_200, realizedPnl: -300, availableFunds: 30_000, buyingPower: 120_000, initMargin: 45_000, maintMargin: 40_000, excessLiquidity: 30_000 },
    } as unknown as Account;
    render(<AccountNow account={account} />);
    expect(plain(screen.getByText('Net liquidation value').nextSibling!.textContent)).toBe('€100,000');
    // Without the desk's own figure (an engine of before), IBKR's alone.
    expect(screen.getByText('IBKR realized')).toBeTruthy();
    expect(screen.queryByText('Day realized')).toBeNull();
    expect(screen.getByText('Negative: borrowed on margin, with interest')).toBeTruthy();
    expect(screen.getByText(/Leverage 1.5/)).toBeTruthy();
    // No interest without IBKR's accrual, no currency rows without IBKR's list.
    expect(screen.queryByText('Margin loan interest')).toBeNull();
    expect(screen.queryByText(/^of which /)).toBeNull();
    cleanup();
    // Euros deposited beside a loan in dollars: the total looks positive, the dollar row says the loan and its cost.
    render(
      <AccountNow
        account={{ ...account, balances: { ...account.balances!, cash: 1_200 }, cashByCurrency: [{ currency: 'EUR', amount: 10_400, base: 10_400 }, { currency: 'USD', amount: -10_000, base: -9_200 }] } as Account}
      />,
    );
    const cashRow = (label: string) => plain(screen.getByText(label).closest('div')!.textContent);
    expect(cashRow('Cash')).toMatch(/All currencies, in EUR€1,200/);
    expect(cashRow('of which EUR')).toMatch(/€10,400$/);
    expect(cashRow('of which USD')).toMatch(/Borrowed on margin, with interest: -€9,200-\$10,000/);
    expect(screen.queryByText('Negative: borrowed on margin, with interest')).toBeNull();
    cleanup();
    // Euros alone: the total says it all.
    render(<AccountNow account={{ ...account, cashByCurrency: [{ currency: 'EUR', amount: -50_000, base: -50_000 }] } as Account} />);
    expect(screen.queryByText(/^of which /)).toBeNull();
    expect(screen.getByText('Negative: borrowed on margin, with interest')).toBeTruthy();
    cleanup();
    // The loan's interest beside the leverage: the month at IBKR's pace from a week on, what accrued so far before.
    const owing = { ...account, balances: { ...account.balances!, accruedCash: -17.36 } } as Account;
    render(<AccountNow account={owing} now={Date.UTC(2026, 11, 15, 15)} />);
    const interestRow = () => plain(screen.getByText('Margin loan interest').closest('div')!.textContent);
    expect(interestRow()).toMatch(/Estimated: €17 accrued since the 1st of the month€38 a month/);
    cleanup();
    render(<AccountNow account={{ ...owing, balances: { ...owing.balances!, accruedCash: -55.47 } } as Account} now={Date.UTC(2026, 11, 2, 8)} />);
    expect(interestRow()).toMatch(/Accrued, not charged yet.*from the 8th\.€55/);
    cleanup();
    render(<AccountNow account={{ ...account, balances: { ...account.balances!, buyingPower: Number.NaN } } as Account} />);
    expect(screen.getByText('Buying power').parentElement!.textContent).toMatch(/—/);
  });

  it('says the Simulation’s figures as its own, its Reg T margin and what it leaves out, and nothing IBKR would do', () => {
    const account = {
      simulated: true, baseCurrency: 'USD', nav: 50_000, grossPositionValue: 3_600, marginCushion: 1,
      balances: { cash: 46_400, unrealizedPnl: 0, realizedPnl: 0, availableFunds: 46_400, buyingPower: 46_400, initMargin: 0, maintMargin: 0, excessLiquidity: 50_000 },
    } as unknown as Account;
    render(<AccountNow account={account} />);
    expect(screen.getByText(/^Live, .*the Simulation charges no interest/)).toBeTruthy();
    expect(screen.getByText('Margin cushion 100%, comfortable. At zero, the Simulation refuses any order that adds risk, but sells nothing on its own.')).toBeTruthy();
    expect(screen.getByRole('meter')).toBeTruthy();
    expect(screen.getByText(/Margin follows IBKR’s rule for stocks \(Reg T\).*It never liquidates/)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/IBKR’s live figures|IBKR sells|Realized IBKR/);
  });

  it("shows the day's realized as the desk matches the trades, IBKR's average-cost figure below", () => {
    const account = {
      baseCurrency: 'EUR', nav: 26_000, grossPositionValue: 30_000, marginCushion: 0.3,
      balances: { cash: 1_000, unrealizedPnl: -2_291, realizedPnl: -1_687, availableFunds: 5_000, buyingPower: 20_000, initMargin: 10_000, maintMargin: 8_000, excessLiquidity: 6_000 },
      dayRealized: -417,
    } as unknown as Account;
    render(<AccountNow account={account} />);
    const row = (label: string) => plain(screen.getByText(label).closest('div')!.textContent);
    expect(row('Day realized')).toMatch(/The day’s buys and sales matched together, fees deducted-€417/);
    expect(row('IBKR realized')).toMatch(/Sales valued at the position’s average cost-€1,687/);
    // The desk's figure first.
    const text = document.body.textContent!;
    expect(text.indexOf('Day realized')).toBeLessThan(text.indexOf('IBKR realized'));
  });

  it('imports a Fortuneo statement, shows what it says, and takes it out', async () => {
    const empty: FortuneoReport = { currency: 'EUR', files: [], from: null, to: null, operations: 0, cash: null, invested: 0, totals: { deposits: 0, withdrawals: 0, realized: 0, dividends: 0, fees: 0, net: 0 }, years: [], positions: [], trades: [], stats: { trades: 0, wins: 0, winRate: null, profitFactor: null, averageWin: null, averageLoss: null, best: null, worst: null, averageDays: null }, warnings: [] };
    const full: FortuneoReport = {
      ...empty,
      files: [{ id: 'f1', name: 'HistoriqueOperationsPEATitres.csv', importedAt: Date.UTC(2026, 10, 14, 10), kind: 'titres', rows: 6, from: '2025-03-10', to: '2026-09-01' }],
      from: '2025-03-10', to: '2026-09-01', operations: 6, invested: 804,
      totals: { deposits: 0, withdrawals: 0, realized: 196, dividends: 20, fees: 8, net: 216 },
      years: [{ year: 2026, start: 201, end: 804, deposits: 0, withdrawals: 0, realized: 196, dividends: 20, fees: 7, net: 216, simple: 216 / 201 }],
      positions: [{ symbol: 'TESTCO', qty: 6, avgCost: 100.5, cost: 603, since: '2026-01-05' }],
      trades: [{ symbol: 'TESTCO', openedOn: '2026-01-05', closedOn: '2026-09-01', qty: 4, cost: 402, proceeds: 598, pnl: 196 }],
      stats: { trades: 1, wins: 1, winRate: 1, profitFactor: null, averageWin: 196, averageLoss: null, best: 196, worst: 196, averageDays: 239 },
      warnings: ['1 sale without a known purchase: securities statement incomplete?'],
    };
    let report = empty;
    const asked: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        asked.push(`${init?.method ?? 'GET'} ${url}`);
        if (init?.method === 'POST') {
          const body = JSON.parse(init.body as string) as { name: string; content: string };
          // The file's text, decoded, reaches the engine.
          if (!body.content.includes("Prix d'éxé")) return json({ error: `${body.name}: not a Fortuneo statement.` }, 400);
          report = full;
          return json({ added: true, report });
        }
        if (init?.method === 'DELETE') report = empty;
        return json(report);
      }),
    );
    render(<StatementsView broker="fortuneo" />);
    await screen.findByText(/No statement yet\./);
    const input = screen.getByLabelText('Fortuneo PEA statements') as HTMLInputElement;
    // As Fortuneo writes it: Windows-1252, one byte an accented letter.
    const text = "libellé;Opération;Place;Date;Qté;Prix d'éxé;Montant brut;Courtage;Montant net;Devise\nTESTCO;Achat comptant;PAR;05/01/2026;10;100,00;-1000,00;-2,00;-1002,00;EUR";
    const file = new File([Uint8Array.from(text, (ch) => ch.charCodeAt(0))], 'HistoriqueOperationsPEATitres.csv', { type: 'text/csv' });
    fireEvent.change(input, { target: { files: [file] } });
    await screen.findByText('1 statement imported.');
    expect(screen.getByText('Securities operations')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Export as one CSV' }).getAttribute('href')).toBe('/api/statements/fortuneo/operations.csv');
    expect(plain(screen.getByText('Net result').nextSibling!.textContent)).toBe('+€216');
    expect(plain(screen.getByText('Sales result').nextSibling!.textContent)).toBe('+€196');
    expect(screen.getByText('1 sale without a known purchase: securities statement incomplete?')).toBeTruthy();
    expect(screen.getAllByText('TESTCO', { selector: 'th' })).toHaveLength(2);
    expect(screen.getByText(/1 sale, 1 winning \(100%\), 239 days held on average\./)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await screen.findByText(/No statement yet\./);
    expect(asked).toContain('DELETE /api/statements/fortuneo/files/f1');
  });
});
