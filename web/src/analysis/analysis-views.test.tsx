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
    expect(plain(screen.getByText('Valeur nette de liquidation').nextSibling!.textContent)).toBe('100 000 €');
    // Without the desk's own figure (an engine of before), IBKR's alone.
    expect(screen.getByText('Réalisé IBKR')).toBeTruthy();
    expect(screen.queryByText('Réalisé du jour')).toBeNull();
    expect(screen.getByText('Négatif : emprunté sur marge, avec intérêts')).toBeTruthy();
    expect(screen.getByText(/Levier 1,5/)).toBeTruthy();
    // No interest without IBKR's accrual, no currency rows without IBKR's list.
    expect(screen.queryByText('Intérêts de l’emprunt')).toBeNull();
    expect(screen.queryByText(/^dont /)).toBeNull();
    cleanup();
    // Euros deposited beside a loan in dollars: the total looks positive, the dollar row says the loan and its cost.
    render(
      <AccountNow
        account={{ ...account, balances: { ...account.balances!, cash: 1_200 }, cashByCurrency: [{ currency: 'EUR', amount: 10_400, base: 10_400 }, { currency: 'USD', amount: -10_000, base: -9_200 }] } as Account}
      />,
    );
    const cashRow = (label: string) => plain(screen.getByText(label).closest('div')!.textContent);
    expect(cashRow('Cash')).toMatch(/Toutes devises, en EUR1 200 €/);
    expect(cashRow('dont EUR')).toMatch(/10 400 €$/);
    expect(cashRow('dont USD')).toMatch(/Emprunté sur marge, avec intérêts : -9 200 €-10 000 \$/);
    expect(screen.queryByText('Négatif : emprunté sur marge, avec intérêts')).toBeNull();
    cleanup();
    // Euros alone: the total says it all.
    render(<AccountNow account={{ ...account, cashByCurrency: [{ currency: 'EUR', amount: -50_000, base: -50_000 }] } as Account} />);
    expect(screen.queryByText(/^dont /)).toBeNull();
    expect(screen.getByText('Négatif : emprunté sur marge, avec intérêts')).toBeTruthy();
    cleanup();
    // The loan's interest beside the leverage: the month at IBKR's pace from a week on, what accrued so far before.
    const owing = { ...account, balances: { ...account.balances!, accruedCash: -17.36 } } as Account;
    render(<AccountNow account={owing} now={Date.UTC(2026, 11, 15, 15)} />);
    const interestRow = () => plain(screen.getByText('Intérêts de l’emprunt').closest('div')!.textContent);
    expect(interestRow()).toMatch(/Estimé : 17 € courus depuis le 1er du mois38 € par mois/);
    cleanup();
    render(<AccountNow account={{ ...owing, balances: { ...owing.balances!, accruedCash: -55.47 } } as Account} now={Date.UTC(2026, 11, 2, 8)} />);
    expect(interestRow()).toMatch(/Courus, pas encore prélevés.*à partir du 8\.55 €/);
    cleanup();
    render(<AccountNow account={{ ...account, balances: { ...account.balances!, buyingPower: Number.NaN } } as Account} />);
    expect(screen.getByText('Pouvoir d’achat').parentElement!.textContent).toMatch(/—/);
  });

  it('says the Simulation’s figures as its own, its Reg T margin and what it leaves out, and nothing IBKR would do', () => {
    const account = {
      simulated: true, baseCurrency: 'USD', nav: 50_000, grossPositionValue: 3_600, marginCushion: 1,
      balances: { cash: 46_400, unrealizedPnl: 0, realizedPnl: 0, availableFunds: 46_400, buyingPower: 46_400, initMargin: 0, maintMargin: 0, excessLiquidity: 50_000 },
    } as unknown as Account;
    render(<AccountNow account={account} />);
    expect(screen.getByText(/^En direct, .*la Simulation ne compte ni intérêts/)).toBeTruthy();
    expect(screen.getByText('Réserve de marge 100 %, confortable : à zéro, la Simulation refuse les ordres qui ajoutent du risque, sans rien vendre d’elle-même.')).toBeTruthy();
    expect(screen.getByRole('meter')).toBeTruthy();
    expect(screen.getByText(/La marge suit la règle d’IBKR pour les actions \(Reg T\).*Elle ne liquide rien/)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/chiffres d’IBKR|IBKR vend|Réalisé IBKR/);
  });

  it("shows the day's realized as the desk matches the trades, IBKR's average-cost figure below", () => {
    const account = {
      baseCurrency: 'EUR', nav: 26_000, grossPositionValue: 30_000, marginCushion: 0.3,
      balances: { cash: 1_000, unrealizedPnl: -2_291, realizedPnl: -1_687, availableFunds: 5_000, buyingPower: 20_000, initMargin: 10_000, maintMargin: 8_000, excessLiquidity: 6_000 },
      dayRealized: -417,
    } as unknown as Account;
    render(<AccountNow account={account} />);
    const row = (label: string) => plain(screen.getByText(label).closest('div')!.textContent);
    expect(row('Réalisé du jour')).toMatch(/Achats et ventes du jour rapprochés entre eux, frais déduits-417 €/);
    expect(row('Réalisé IBKR')).toMatch(/Ventes valorisées au coût moyen de la position-1 687 €/);
    // The desk's figure first.
    const text = document.body.textContent!;
    expect(text.indexOf('Réalisé du jour')).toBeLessThan(text.indexOf('Réalisé IBKR'));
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
      warnings: ['1 vente sans achat connu : relevé titres incomplet ?'],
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
          if (!body.content.includes("Prix d'éxé")) return json({ error: `${body.name} n'est pas un relevé Fortuneo.` }, 400);
          report = full;
          return json({ added: true, report });
        }
        if (init?.method === 'DELETE') report = empty;
        return json(report);
      }),
    );
    render(<StatementsView broker="fortuneo" />);
    await screen.findByText(/Aucun relevé\./);
    const input = screen.getByLabelText('Relevés PEA Fortuneo') as HTMLInputElement;
    // As Fortuneo writes it: Windows-1252, one byte an accented letter.
    const text = "libellé;Opération;Place;Date;Qté;Prix d'éxé;Montant brut;Courtage;Montant net;Devise\nTESTCO;Achat comptant;PAR;05/01/2026;10;100,00;-1000,00;-2,00;-1002,00;EUR";
    const file = new File([Uint8Array.from(text, (ch) => ch.charCodeAt(0))], 'HistoriqueOperationsPEATitres.csv', { type: 'text/csv' });
    fireEvent.change(input, { target: { files: [file] } });
    await screen.findByText('1 relevé importé.');
    expect(screen.getByText('Opérations sur titres')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Exporter en un CSV' }).getAttribute('href')).toBe('/api/statements/fortuneo/operations.csv');
    expect(plain(screen.getByText('Résultat net').nextSibling!.textContent)).toBe('+216 €');
    expect(plain(screen.getByText('Résultat des ventes').nextSibling!.textContent)).toBe('+196 €');
    expect(screen.getByText('1 vente sans achat connu : relevé titres incomplet ?')).toBeTruthy();
    expect(screen.getAllByText('TESTCO', { selector: 'th' })).toHaveLength(2);
    expect(screen.getByText(/1 vente, 1 gagnante \(100 %\), 239 jours de détention en moyenne\./)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retirer' }));
    await screen.findByText(/Aucun relevé\./);
    expect(asked).toContain('DELETE /api/statements/fortuneo/files/f1');
  });
});
