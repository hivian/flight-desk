// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { API } from '../../../shared/api.ts';
import type { Account, Company, TradeSummary, WorkingOrder } from '../../../shared/schemas.ts';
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
    expect(screen.getByText(/poursuivre à la hausse une soixantaine de séances.*contraire pour une vente à découvert/)).toBeTruthy();
    cleanup();
    render(<CompanyMenu company={{ ...company, earnings: company.earnings.slice(0, 1) }} today="2026-08-12" />);
    expect(screen.getByRole('button', { name: 'Derniers résultats : le détail' }).textContent).toBe('BPA +25 %');
  });

  it('lists every trade on its row, the latest event first, the open ones tinted, nothing to unfold; the closed one makes its picture', async () => {
    const trade = (id: string, closedAt: number | null): TradeSummary => ({
      id, symbol: id === 'open' ? 'AIR' : 'TTE', currency: 'EUR', side: 'LONG', openedAt: 1_700_000_000_000, closedAt, qty: 10,
      entryPrice: id === 'before' ? null : 58, exitPrice: closedAt ? 60 : null, pnl: closedAt ? 18 : null, commissions: 2, r: closedAt ? 1.2 : null, decision: null, review: null,
    });
    vi.stubGlobal('fetch', vi.fn(async () => json([trade('open', null), trade('closed', 1_700_000_100_000), trade('before', null)])));
    render(<TradesView baseCurrency="EUR" account={null} instruments={[]} />);
    await screen.findByRole('cell', { name: 'AIR' });
    const rows = screen.getAllByRole('row').slice(1);
    expect(rows).toHaveLength(3);
    // Closed after the others opened: it comes first, a trade just closed is not left down the list.
    expect(rows[0]!.textContent).toContain('TTE');
    expect(rows[0]!.className).not.toContain('bg-set/10');
    expect(rows[1]!.className).toContain('bg-set/10');
    expect(screen.getByText('avant relevé')).toBeTruthy();
    // One stock alone, then by result: the open trades (no P&L yet) after the closed one.
    fireEvent.change(screen.getByRole('combobox', { name: 'Valeur' }), { target: { value: 'AIR' } });
    expect(screen.getAllByRole('row').slice(1).map((row) => row.textContent)).toEqual([expect.stringContaining('AIR')]);
    fireEvent.change(screen.getByRole('combobox', { name: 'Valeur' }), { target: { value: '' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Trier par' }), { target: { value: 'pnl' } });
    expect(screen.getAllByRole('row')[1]!.textContent).toContain('TTE');
    // Nothing unfolds under a row: the one button is the closed trade's picture, which the open ones have not.
    expect(screen.getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual(['Image du trade TTE']);
    fireEvent.click(screen.getByRole('button', { name: 'Image du trade TTE' }));
    const dialog = await screen.findByRole('dialog', { name: 'Image du trade' });
    expect(within(dialog).getByRole('button', { name: 'Enregistrer' })).toBeTruthy();
    expect(within(dialog).getByLabelText('Montrer le résultat en EUR')).toBeTruthy();
    cleanup();
    vi.stubGlobal('fetch', vi.fn(async () => json([])));
    render(<TradesView baseCurrency="EUR" account={null} instruments={[]} />);
    await screen.findByText(/Aucun trade relevé/);
  });

  it('puts the entries still waiting at IBKR first, cancels the desk’s own after asking, and leaves the others alone', async () => {
    const order = (id: string, patch: Partial<WorkingOrder>): WorkingOrder => ({ id, symbol: 'SPCX', action: 'BUY', role: 'entry', price: null, qty: 100, ownedByDesk: true, bracket: null, ...patch });
    const orders = [order('1', {}), order('2', { symbol: 'TSLA', price: 398.1, orderType: 'LMT', ownedByDesk: false }), order('3', { role: 'stop', price: 131.38, action: 'SELL' })];
    const account = { mode: 'live', connected: true, positions: [], orders } as unknown as Account;
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => json([]));
    vi.stubGlobal('fetch', fetch);
    render(<TradesView baseCurrency="EUR" account={account} instruments={[]} />);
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
