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

describe('“Now”', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('says one thing of the day: what is left before its loss limit, or that it is reached', () => {
    show(account({ positions: [position('AAPL')], orders: [order('1', 'AAPL')] }));
    // 1.5 % of 50,000 less the 250 lost.
    expect(text()).toMatch(/\$?.*500 left before your daily loss limit\./);
    expect(screen.queryByRole('heading', { name: 'Needs a look' })).toBeNull();
    cleanup();
    show(account({ dayPnl: -900 }));
    expect(text()).toContain('Your daily loss limit is reached.');
    expect(text()).not.toContain('Left');
  });

  it('reddens the day’s bar up to the limit on a loss, and has green on a gain alone, however large', () => {
    const bar = (dayPnl: number) => {
      cleanup();
      show(account({ dayPnl }));
      const lost = document.querySelector<HTMLElement>('section [aria-hidden="true"] > div')!;
      return `${lost.parentElement!.className.includes('bg-good') ? 'green' : 'empty'}, red ${lost.style.width}`;
    };
    // Against 1.5 % of 50,000.
    expect([-375, -5_000, 0, 375, 5_000].map(bar)).toEqual(['empty, red 50%', 'empty, red 100%', 'empty, red 0%', 'green, red 0%', 'green, red 0%']);
    expect(text()).toMatch(/Your daily loss limit: .*750/);
  });

  it('warns only when the stops, all hit, would go past what is left', () => {
    show(account({ dayPnl: -600, positions: [position('AAPL')], orders: [order('1', 'AAPL')] }));
    // 20 × (110 − 95), against 750 − 600.
    expect(text()).toMatch(/Your stops can go past your daily limitIf they are all hit, you lose another .*300; you have .*150/);
  });

  it('shows missing what is not known: no day P&L yet, no price, positions not listed', () => {
    show(account({ dayPnl: Number.NaN, positions: [position('AAPL', { marketPrice: Number.NaN })], orders: [order('1', 'AAPL')] }));
    expect(text()).toContain('No day P&L yet, so what is left before your limit is unknown.');
    expect(within(screen.getByRole('button', { name: /AAPL/ })).getAllByText(/—/).length).toBeGreaterThan(1);
    cleanup();
    show(account({ positionsKnown: false }));
    expect(text()).toContain('IBKR has not listed your positions yet.');
    cleanup();
    show(null);
    screen.getByRole('status');
  });

  it('leads each thing to see where it is dealt with; a stock the desk does not follow only says', () => {
    const held = [position('AAPL', { marketPrice: 95.5 }), position('TSLA'), position('OUT')];
    const { onChart, onStop, onView } = show(account({ marginCushion: 0.1, positions: held, orders: [order('1', 'AAPL')] }), { unread: 2 });
    const see = within(screen.getByRole('heading', { name: 'Needs a look' }).closest('section')!);
    expect(see.getAllByRole('listitem').map((item) => item.querySelector('b')!.textContent)).toEqual([
      'Low margin cushion',
      'TSLA has no stop',
      'OUT has no stop',
      'AAPL is close to its stop',
      '2 notes from Hermes to read',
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
    const list = within(screen.getByRole('heading', { name: 'Working orders' }).closest('section')!);
    expect(list.getAllByRole('listitem').map((item) => item.textContent)).toEqual(['AMZNBuy 24, limit 181.50Cancel', 'AAPLSell 20, at marketCancel', 'TSLABuy 20, 200.00placed outside the desk (TWS)']);
    fireEvent.click(list.getByRole('button', { name: 'Cancel the AMZN order' }));
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.click(within(await screen.findByRole('dialog', { name: "Cancel order" })).getAllByRole('button').at(-1)!);
    await waitFor(() => expect(fetch.mock.calls).toEqual([[`${API.orders}/1`, expect.objectContaining({ method: 'DELETE' })]]));
    await screen.findByText('Order cancelled.');
  });
});
