// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { API } from '../../../shared/api.ts';
import type { Account, Company, Quote, TradeSummary, WorkingOrder } from '../../../shared/schemas.ts';
import { SESSION_LOST } from '../api.ts';
import { Caution } from './Caution.tsx';
import { LoginGate } from './LoginGate.tsx';
import { CompanyMenu } from '../topbar/CompanyMenu.tsx';
import { TradesView } from '../trades/TradesView.tsx';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('views', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('opens the desk on its password, says a wrong one, and asks again once the session is lost', async () => {
    let authenticated = false;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url === API.session && init?.method === 'POST') {
          const ok = JSON.parse(init.body as string).password === 'bon mot de passe';
          authenticated ||= ok;
          return ok ? new Response(null, { status: 204 }) : json({ error: 'Mot de passe incorrect.' }, 401);
        }
        return json({ required: true, authenticated });
      }),
    );
    render(<LoginGate>Le poste</LoginGate>);
    const password = await screen.findByLabelText('Mot de passe');
    fireEvent.change(password, { target: { value: 'faux' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ouvrir le poste' }));
    await screen.findByText('Mot de passe incorrect.');
    fireEvent.change(password, { target: { value: 'bon mot de passe' } });
    fireEvent.submit(password.closest('form')!);
    await screen.findByText('Le poste');
    authenticated = false;
    act(() => void window.dispatchEvent(new Event(SESSION_LOST)));
    await screen.findByRole('button', { name: 'Ouvrir le poste' });
  });

  it('opens at once a desk without password, and retries while the engine is away', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let up = false;
    vi.stubGlobal('fetch', vi.fn(async () => (up ? json({ required: false, authenticated: true }) : Promise.reject(new TypeError('fetch failed')))));
    render(<LoginGate>Le poste</LoginGate>);
    await screen.findByText(/Nouvel essai dans 3 s/);
    up = true;
    await act(async () => void (await vi.advanceTimersByTimeAsync(3000)));
    await screen.findByText('Le poste');
  });

  it('shows the link problem first, then what IBKR did, until dismissed', () => {
    const { rerender } = render(<Caution link={{ title: 'IBKR déconnecté', detail: 'Cours figés.' }} notice={{ at: 1, message: 'IBKR a refusé le stop.' }} />);
    expect(screen.getByRole('alert').textContent).toMatch(/IBKR déconnecté/);
    const run = vi.fn();
    rerender(<Caution link={{ title: 'IBKR déconnecté', detail: 'Cours figés.', action: { label: 'Reconnecter le compte démo', run } }} notice={null} />);
    fireEvent.click(screen.getByRole('button', { name: 'Reconnecter le compte démo' }));
    expect(run).toHaveBeenCalledOnce();
    rerender(<Caution link={null} notice={{ at: 1, message: 'IBKR a refusé le stop.' }} />);
    expect(screen.getByRole('alert').textContent).toMatch(/IBKR a refusé le stop/);
    fireEvent.click(screen.getByRole('button', { name: 'Masquer' }));
    expect(screen.queryByRole('alert')).toBeNull();
    rerender(<Caution link={null} notice={{ at: 2, message: 'IBKR a annulé la cible.' }} />);
    expect(screen.getByRole('alert').textContent).toMatch(/annulé la cible/);
  });

  it('says the next report in the bar and opens its details: date, EPS expected, the last reports with their surprise, the next ex-dividend', () => {
    const company: Company = {
      name: 'Airbus SE', sector: 'Industrials', industry: 'Aerospace & Defense', country: 'NL', employees: null, website: null,
      earnings: [
        { date: '2026-07-30', epsActual: 1.5, epsEstimate: 1.2 },
        { date: '2026-11-15', epsActual: null, epsEstimate: 3.01 },
      ],
      dividends: [{ exDate: '2027-04-21', payDate: null, amount: 3.2 }],
      splits: [],
    };
    render(<CompanyMenu company={company} today="2026-11-13" />);
    const button = screen.getByRole('button', { name: /^Résultats dans 2 jours/ });
    expect(button.textContent).toBe('Résultats dans 2 jours');
    fireEvent.click(button);
    expect(screen.getByText(/BPA attendu 3,01/)).toBeTruthy();
    expect(screen.getByText('+25 %')).toBeTruthy();
    expect(screen.getByText('Prochain détachement')).toBeTruthy();
    cleanup();
    const { container } = render(<CompanyMenu company={{ ...company, earnings: [] }} today="2026-11-13" />);
    expect(container.textContent).toBe('');
    cleanup();
    // Within ninety days of a report, its surprise beside it in the bar, and what it means in the menu; with no report
    // announced, the surprise alone.
    render(<CompanyMenu company={company} today="2026-08-12" />);
    const withSurprise = screen.getByRole('button', { name: /^Résultats le 15 nov/ });
    expect(withSurprise.textContent).toMatch(/BPA \+25 %/);
    expect(withSurprise.querySelector('.text-good-ink')?.textContent).toBe('BPA +25 %');
    fireEvent.click(withSurprise);
    expect(screen.getByText(/BPA 1,50 contre 1,20 attendu/)).toBeTruthy();
    expect(screen.getByText(/monter encore pendant une soixantaine de séances.*gêne une vente à découvert/)).toBeTruthy();
    cleanup();
    render(<CompanyMenu company={{ ...company, earnings: company.earnings.slice(0, 1) }} today="2026-08-12" />);
    expect(screen.getByRole('button', { name: 'Derniers résultats : le détail' }).textContent).toBe('BPA +25 %');
    cleanup();
    // A phone's bar has the room for the day alone; the button still says all of it.
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    render(<CompanyMenu company={company} today="2026-11-13" />);
    expect(screen.getByRole('button', { name: /^Résultats dans 2 jours/ }).textContent).toBe('Rés. 15 nov.');
  });

  it('lists every trade on its row, the open ones on top and tinted, then the latest event first, nothing to unfold; the closed one makes its picture', async () => {
    const trade = (id: string, closedAt: number | null): TradeSummary => ({
      id, symbol: id === 'open' ? 'AIR' : 'TTE', currency: 'EUR', side: 'LONG', openedAt: 1_700_000_000_000, closedAt, qty: 10,
      entryPrice: id === 'before' ? null : 58, exitPrice: closedAt ? 60 : null, pnl: closedAt ? 18 : null, commissions: 2, r: closedAt ? 1.2 : null, decision: null, review: null, setup: null, mistakes: [],
    });
    vi.stubGlobal('fetch', vi.fn(async () => json([trade('open', null), trade('closed', 1_700_000_100_000), trade('before', null)])));
    render(<TradesView baseCurrency="EUR" account={null} instruments={[]} quotes={{}} />);
    await screen.findByRole('cell', { name: 'AIR' });
    const rows = screen.getAllByRole('row').slice(1);
    expect(rows).toHaveLength(3);
    // The open trades on top, even with a trade closed since they opened; the closed one below them.
    expect(rows.map((row) => row.className.includes('bg-set/10'))).toEqual([true, true, false]);
    expect(rows[2]!.textContent).toContain('TTE');
    expect(screen.getByText('avant l’historique')).toBeTruthy();
    // One stock alone, then by result: the open trades (no P&L yet) still on top.
    fireEvent.change(screen.getByRole('combobox', { name: 'Valeur' }), { target: { value: 'AIR' } });
    expect(screen.getAllByRole('row').slice(1).map((row) => row.textContent)).toEqual([expect.stringContaining('AIR')]);
    fireEvent.change(screen.getByRole('combobox', { name: 'Valeur' }), { target: { value: '' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Trier par' }), { target: { value: 'pnl' } });
    expect(screen.getAllByRole('row')[3]!.textContent).toContain('TTE');
    // Nothing unfolds under a row: the closed trade's buttons are its mistakes' list and its picture, which the open ones have not.
    expect(screen.getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual(['Erreurs du trade TTE', 'Image du trade TTE']);
    fireEvent.click(screen.getByRole('button', { name: 'Image du trade TTE' }));
    const dialog = await screen.findByRole('dialog', { name: 'Image du trade' });
    expect(within(dialog).getByRole('button', { name: 'Enregistrer' })).toBeTruthy();
    expect(within(dialog).getByLabelText('Montrer le résultat en EUR')).toBeTruthy();
    cleanup();
    vi.stubGlobal('fetch', vi.fn(async () => json([])));
    render(<TradesView baseCurrency="EUR" account={null} instruments={[]} quotes={{}} />);
    await screen.findByText(/Aucun trade pour l’instant/);
  });

  it('shows an open trade’s P&L at the last price, long and short, in the account’s currency, and nothing it cannot know', async () => {
    const trade = (symbol: string, side: 'LONG' | 'SHORT'): TradeSummary => ({
      id: symbol, symbol, currency: 'USD', side, openedAt: 1_700_000_000_000, closedAt: null, qty: 10,
      entryPrice: 100, exitPrice: null, pnl: null, commissions: 1, r: null, decision: null, review: null, setup: null, mistakes: [],
    });
    const position = (symbol: string, qty: number, marketPrice: number) => ({ symbol, qty, avgCost: 100, currency: 'USD', marketPrice, tracked: true });
    const account = {
      mode: 'live', connected: true, orders: [], fxToBase: { USD: 0.5 },
      // Quoted; at the broker's price alone; priced nowhere; held the other way round than the trade.
      positions: [position('UP', 10, 101), position('DOWN', -10, 104), position('BLIND', 10, Number.NaN), position('FLIP', -10, 90)],
    } as unknown as Account;
    vi.stubGlobal('fetch', vi.fn(async () => json([trade('UP', 'LONG'), trade('DOWN', 'SHORT'), trade('BLIND', 'LONG'), trade('FLIP', 'LONG')])));
    const quotes = { UP: { symbol: 'UP', last: 110 } } as unknown as Readonly<Record<string, Quote>>;
    render(<TradesView baseCurrency="EUR" account={account} instruments={[]} quotes={quotes} />);
    await screen.findByRole('cell', { name: 'UP' });
    const pnl = (symbol: string) => within(screen.getAllByRole('row').find((r) => r.textContent!.includes(symbol))!).getAllByRole('cell')[7]!.textContent!.replace(/\s/g, ' ');
    // 10 × (110 − 100) × 0.5, then −10 × (104 − 100) × 0.5.
    expect(pnl('UP')).toBe('+50 €');
    expect(pnl('DOWN')).toBe('-20 €');
    expect(pnl('BLIND')).toBe('—');
    expect(pnl('FLIP')).toBe('—');
    // By result, the open trades follow the P&L they show.
    fireEvent.change(screen.getByRole('combobox', { name: 'Trier par' }), { target: { value: 'pnl' } });
    expect(screen.getAllByRole('row').slice(1, 3).map((r) => within(r).getAllByRole('cell')[2]!.textContent)).toEqual(['UP', 'DOWN']);
  });

  it('sets the setup of a trade without one, keeps the ticket’s, tags the mistakes of a closed trade with Hermes’ proposals marked, and filters by setup', async () => {
    const trade = (id: string, patch: Partial<TradeSummary>): TradeSummary => ({
      id, symbol: id.toUpperCase(), currency: 'EUR', side: 'LONG', openedAt: 1_700_000_000_000, closedAt: 1_700_000_100_000, qty: 10,
      entryPrice: 58, exitPrice: 60, pnl: 18, commissions: 2, r: 1, decision: null, review: null, setup: null, mistakes: [], ...patch,
    });
    const trades = [
      trade('desk', { decision: { setup: 'breakout', stop: 57, target: 62 }, setup: 'breakout', review: { verdict: 'early_exit', reasons: 'Sorti avant.', reviewedAt: 1_700_000_200_000, brokenRules: [], mistakes: ['moved-stop'] } }),
      trade('tws', {}),
      trade('held', { closedAt: null, exitPrice: null, pnl: null, r: null }),
    ];
    const patched: { url: string; body: unknown }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === 'PATCH') {
          const body = JSON.parse(init.body as string) as Partial<TradeSummary>;
          patched.push({ url, body });
          return json({ ...trades.find((t) => url.endsWith(`/${t.id}`)), ...body });
        }
        return url === API.trades ? json(trades) : json({ error: 'aucune' }, 404);
      }),
    );
    render(<TradesView baseCurrency="EUR" account={null} instruments={[]} quotes={{}} />);
    await screen.findByRole('cell', { name: 'DESK' });
    const row = (symbol: string) => screen.getAllByRole('row').find((r) => r.textContent!.includes(symbol))!;
    // Picked in the ticket: shown, not changeable. Placed elsewhere: chosen here, the retired setups not offered.
    expect(within(row('DESK')).queryByRole('combobox')).toBeNull();
    expect(within(row('DESK')).getByText('Cassure')).toBeTruthy();
    fireEvent.change(screen.getByRole('combobox', { name: 'Setup du trade TWS' }), { target: { value: 'pullback' } });
    expect(screen.getByRole<HTMLSelectElement>('combobox', { name: 'Setup du trade TWS' }).value).toBe('pullback');
    await waitFor(() => expect(patched).toEqual([{ url: `${API.trades}/tws`, body: { setup: 'pullback' } }]));
    // Hermes' proposal waits in the button until the trader ticks it; an open trade has no mistakes yet.
    expect(within(row('DESK')).getByRole('button', { name: 'Erreurs du trade DESK' }).textContent).toBe('Hermes : Stop déplacé');
    expect(within(row('DESK')).getByText('proposée par Hermes')).toBeTruthy();
    fireEvent.click(within(row('DESK')).getByRole('checkbox', { name: /Stop déplacé/, hidden: true }));
    // Ticked at once, a second one added to it before the engine answers.
    fireEvent.click(within(row('DESK')).getByRole('checkbox', { name: 'FOMO', hidden: true }));
    expect(within(row('DESK')).getByRole('button', { name: 'Erreurs du trade DESK' }).textContent).toBe('Stop déplacé, FOMO');
    await waitFor(() => expect(patched.at(-1)).toEqual({ url: `${API.trades}/desk`, body: { mistakes: ['moved-stop', 'fomo'] } }));
    expect(within(row('HELD')).queryByRole('button', { name: /Erreurs/ })).toBeNull();
    // Filtered on a setup, or on the trades still without one.
    fireEvent.change(screen.getByRole('combobox', { name: 'Setup' }), { target: { value: 'breakout' } });
    expect(screen.getAllByRole('row').slice(1).map((r) => r.textContent)).toEqual([expect.stringContaining('DESK')]);
    fireEvent.change(screen.getByRole('combobox', { name: 'Setup' }), { target: { value: '!none' } });
    expect(screen.getAllByRole('row').slice(1).map((r) => r.textContent)).toEqual([expect.stringContaining('HELD')]);
  });

  it('gives a phone each trade on a line, its result and its R in sight, the rest under a touch', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    const trade = (id: string, patch: Partial<TradeSummary>): TradeSummary => ({
      id, symbol: id, currency: 'EUR', side: 'LONG', openedAt: 1_700_000_000_000, closedAt: 1_700_000_100_000, qty: 10,
      entryPrice: 58, exitPrice: 60, pnl: 18, commissions: 2, r: 1.5, decision: null, review: null, setup: null, mistakes: [], ...patch,
    });
    vi.stubGlobal('fetch', vi.fn(async () => json([trade('TWS', {}), trade('HELD', { closedAt: null, exitPrice: null, pnl: null, r: null, entryPrice: null })])));
    const order = { id: '1', symbol: 'SPCX', action: 'BUY', role: 'entry', price: null, qty: 100, ownedByDesk: true, bracket: null } as WorkingOrder;
    render(<TradesView baseCurrency="EUR" account={{ mode: 'paper', connected: true, positions: [], orders: [order], fxToBase: {} } as unknown as Account} instruments={[]} quotes={{}} />);
    await screen.findByText('TWS', { selector: 'b' });
    expect(screen.queryByRole('table')).toBeNull();
    const lines = [...document.querySelectorAll('summary')].map((line) => line.textContent!.replace(/\s/g, ' '));
    expect(lines).toEqual([expect.stringMatching(/^SPCX.*100en attenteau marché$/), expect.stringMatching(/^HELD.*10en cours—$/), expect.stringMatching(/^TWS.*\+18 €\+1,5 R$/)]);
    // One open at a time, and in it what the desk has in its other columns.
    expect(new Set([...document.querySelectorAll('details')].map((each) => each.getAttribute('name')))).toEqual(new Set(['trade']));
    const inside = (symbol: string) => within(screen.getByText(symbol, { selector: 'b' }).closest('details')!);
    expect([...inside('TWS').getByText('Ouverture').closest('dl')!.querySelectorAll('dt')].map((each) => each.textContent)).toEqual(['Ouverture', 'Entrée', 'Sortie', 'Frais', 'Setup', 'Erreurs']);
    expect([...inside('HELD').getByText('Ouverture').closest('dl')!.querySelectorAll('dt')].map((each) => each.textContent)).toEqual(['Ouverture', 'Entrée', 'Frais', 'Setup']);
    inside('HELD').getByText('avant l’historique');
    fireEvent.click(inside('TWS').getByRole('button', { name: 'Partager le trade en image', hidden: true }));
    await screen.findByRole('dialog', { name: 'Image du trade' });
    fireEvent.click(inside('SPCX').getByRole('button', { name: 'Annuler l’entrée SPCX', hidden: true }));
    await screen.findByRole('dialog', { name: "Supprimer l'ordre" });
  });

  it('puts the entries still waiting at IBKR first, cancels the desk’s own after asking, and leaves the others alone', async () => {
    const order = (id: string, patch: Partial<WorkingOrder>): WorkingOrder => ({ id, symbol: 'SPCX', action: 'BUY', role: 'entry', price: null, qty: 100, ownedByDesk: true, bracket: null, ...patch });
    const orders = [order('1', {}), order('2', { symbol: 'TSLA', price: 398.1, orderType: 'LMT', ownedByDesk: false }), order('3', { role: 'stop', price: 131.38, action: 'SELL' })];
    const account = { mode: 'live', connected: true, positions: [], orders } as unknown as Account;
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => json([]));
    vi.stubGlobal('fetch', fetch);
    render(<TradesView baseCurrency="EUR" account={account} instruments={[]} quotes={{}} />);
    await screen.findByText('SPCX');
    // The two entries, not the stop: a market one, a limit one placed outside the desk.
    const rows = screen.getAllByRole('row').slice(1);
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).getByText('en attente')).toBeTruthy();
    expect(within(rows[0]!).getByText('au marché')).toBeTruthy();
    expect(within(rows[1]!).getByText('passé hors du poste (TWS)')).toBeTruthy();
    expect(rows[1]!.textContent).toContain('limite');
    fireEvent.click(screen.getByRole('button', { name: 'Annuler l’entrée SPCX' }));
    const dialog = await screen.findByRole('dialog', { name: "Supprimer l'ordre" });
    fireEvent.click(within(dialog).getAllByRole('button').at(-1)!);
    await waitFor(() => expect(fetch.mock.calls.some(([url, init]) => url === `${API.orders}/1` && init?.method === 'DELETE')).toBe(true));
    expect(await screen.findByText('Ordre annulé.')).toBeTruthy();
  });
});
