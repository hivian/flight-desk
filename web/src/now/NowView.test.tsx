// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { API } from '../../../shared/api.ts';
import { DEFAULT_LIMIT_CONFIG } from '../../../shared/risk.ts';
import type { Account, Instrument, OpenPosition, WorkingOrder } from '../../../shared/schemas.ts';
import { NowView } from './NowView.tsx';

const position = (symbol: string, patch: Partial<OpenPosition> = {}): OpenPosition => ({ symbol, currency: 'USD', qty: 20, avgCost: 100, marketPrice: 110, tracked: true, ...patch });
const order = (id: string, symbol: string, patch: Partial<WorkingOrder> = {}): WorkingOrder => ({ id, symbol, action: 'SELL', role: 'stop', price: 95, qty: 20, ownedByDesk: true, bracket: null, ...patch });
const account = (patch: Partial<Account>) =>
  ({ mode: 'paper', connected: true, baseCurrency: 'USD', nav: 50_000, dayPnl: -250, marginCushion: 0.8, tradesToday: 0, observation: null, fxToBase: { USD: 1 }, positions: [], orders: [], ...patch }) as Account;
const instruments = ['AAPL', 'TSLA', 'AMZN'].map((symbol) => ({ symbol, minTick: 0.01, tickBands: [] }) as unknown as Instrument);

function show(shown: Account | null, more: Partial<Parameters<typeof NowView>[0]> = {}) {
  const calls = { onChart: vi.fn(), onStop: vi.fn(), onView: vi.fn() };
  render(<NowView account={shown} quotes={{}} instruments={instruments} limitConfig={DEFAULT_LIMIT_CONFIG} unread={0} {...calls} {...more} />);
  return calls;
}
const text = () => document.body.textContent!.replace(/\s/g, ' ');

describe('« Maintenant »', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('says what is left before the day’s limit and what the stops still risk, the position without one left out and named', () => {
    show(account({ positions: [position('AAPL'), position('TSLA', { qty: -10 })], orders: [order('1', 'AAPL')] }));
    // 1.5 % of 50,000 less the 250 lost; 20 × (110 − 95).
    expect(text()).toMatch(/Il te reste 500 .* fixée à 750 .*\(1,5 % du capital\)/);
    expect(text()).toMatch(/tu perds encore 300 .* au cours actuel\. Sans compter TSLA, sans stop complet\./);
  });

  it('warns when the stops risk more than what is left, and says the limit reached', () => {
    show(account({ dayPnl: -600, positions: [position('AAPL')], orders: [order('1', 'AAPL')] }));
    expect(text()).toMatch(/tu perds encore 300 .* : plus que ce qu’il te reste/);
    cleanup();
    show(account({ dayPnl: -900 }));
    expect(text()).toContain('Ta limite de perte du jour est atteinte');
    expect(text()).not.toContain('Il te reste');
  });

  it('shows missing what is not known: no day P&L yet, no price, positions not listed', () => {
    show(account({ dayPnl: Number.NaN, positions: [position('AAPL', { marketPrice: Number.NaN })], orders: [order('1', 'AAPL')] }));
    expect(text()).toContain('Le P&L du jour n’est pas encore reçu');
    expect(text()).toContain('Ce que tes stops risquent encore est inconnu');
    expect(within(screen.getByRole('button', { name: /AAPL/ })).getAllByText(/—/).length).toBeGreaterThan(1);
    cleanup();
    show(account({ positionsKnown: false }));
    expect(text()).toContain('IBKR n’a pas encore listé tes positions.');
    cleanup();
    show(null);
    screen.getByRole('status');
  });

  it('leads each thing to see where it is dealt with; a stock the desk does not follow only says', () => {
    const held = [position('AAPL', { marketPrice: 95.5 }), position('TSLA'), position('OUT')];
    const { onChart, onStop, onView } = show(account({ marginCushion: 0.1, positions: held, orders: [order('1', 'AAPL')] }), { unread: 2 });
    const see = within(screen.getByRole('heading', { name: 'À regarder' }).closest('section')!);
    expect(see.getAllByRole('listitem').map((item) => item.querySelector('b')!.textContent)).toEqual([
      'Réserve de marge basse',
      'TSLA n’a pas de stop',
      'OUT n’a pas de stop',
      'AAPL approche de son stop',
      '2 notes de Hermes à lire',
    ]);
    fireEvent.click(see.getByRole('button', { name: /TSLA/ }));
    expect(onStop.mock.calls[0]![0]).toMatchObject({ position: { symbol: 'TSLA', qty: 20 }, bare: 20 });
    expect(see.queryByRole('button', { name: /OUT/ })).toBeNull();
    fireEvent.click(see.getByRole('button', { name: /AAPL/ }));
    expect(onChart).toHaveBeenCalledExactlyOnceWith('AAPL');
    fireEvent.click(see.getByRole('button', { name: /notes/ }));
    expect(onView).toHaveBeenCalledExactlyOnceWith('journal');
  });

  it('lists the entries waiting and an exit at the market, and cancels the desk’s own after asking', async () => {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => new Response('[]', { headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', fetch);
    const orders = [
      order('1', 'AMZN', { action: 'BUY', role: 'entry', orderType: 'LMT', price: 181.5, qty: 24 }),
      order('2', 'AAPL', { role: 'target', price: null }),
      order('3', 'TSLA', { action: 'BUY', role: 'entry', price: 200, ownedByDesk: false }),
      order('4', 'AAPL'),
    ];
    show(account({ positions: [position('AAPL')], orders }));
    const list = within(screen.getByRole('heading', { name: 'Ordres en attente' }).closest('section')!);
    expect(list.getAllByRole('listitem').map((item) => item.textContent)).toEqual(['AMZNAchat 24, limite 181,50Annuler', 'AAPLVente 20, au marchéAnnuler', 'TSLAAchat 20, 200,00passé hors du poste (TWS)']);
    fireEvent.click(list.getByRole('button', { name: 'Annuler l’ordre AMZN' }));
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.click(within(await screen.findByRole('dialog', { name: "Supprimer l'ordre" })).getAllByRole('button').at(-1)!);
    await waitFor(() => expect(fetch.mock.calls).toEqual([[`${API.orders}/1`, expect.objectContaining({ method: 'DELETE' })]]));
    await screen.findByText('Ordre annulé.');
  });
});
