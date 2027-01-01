// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { API, STREAM_EVENT } from '../../shared/api.ts';
import type { Account } from '../../shared/schemas.ts';
import * as api from './api.ts';
import { engineRetrying, linkProblem, useAccount, useEngineData, useEngineSetup } from './use-engine.ts';
import { useRules } from './use-rules.ts';
import { useTrades } from './trades/use-trades.ts';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('engine data in the page', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('reads a view’s data for its address, drops an answer for one left behind, and says a failure', async () => {
    let release: (r: Response) => void = () => undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => (url === '/a' ? new Promise<Response>((resolve) => (release = resolve)) : Promise.resolve(url === '/b' ? json({ b: 1 }) : json({ error: 'List not found.' }, 404)))),
    );
    const { result, rerender } = renderHook(({ url }) => useEngineData<Record<string, number>>(url), { initialProps: { url: '/a' } });
    rerender({ url: '/b' });
    await waitFor(() => expect(result.current.data).toEqual({ b: 1 }));
    release(json({ a: 1 }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(result.current.data).toEqual({ b: 1 });
    rerender({ url: '/c' });
    await waitFor(() => expect(result.current.error).toBe('List not found.'));
    act(() => result.current.set({ c: 3 }));
    expect(result.current).toMatchObject({ data: { c: 3 }, error: null });
    act(() => result.current.fail(new TypeError('fetch failed')));
    expect(result.current.error).toMatch(/not answering/);
  });

  it('loads the stocks and the limits, retries every few seconds while the engine is away, and again when a held stock is missing', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let up = false;
    const fetch = vi.fn(async (url: string) => {
      if (!up) throw new TypeError('fetch failed');
      return url === API.instruments ? json([{ symbol: 'AIR' }]) : json({ limits: {} });
    });
    vi.stubGlobal('fetch', fetch);
    const { result, rerender } = renderHook(({ positions }) => useEngineSetup(positions), { initialProps: { positions: [] as never[] } });
    await waitFor(() => expect(result.current.error).toBe(engineRetrying()));
    up = true;
    await act(async () => void (await vi.advanceTimersByTimeAsync(3000)));
    await waitFor(() => expect(result.current.instruments).toEqual([{ symbol: 'AIR' }]));
    const calls = fetch.mock.calls.length;
    rerender({ positions: [{ symbol: 'TTE', tracked: true }] as never[] });
    await waitFor(() => expect(fetch.mock.calls.length).toBeGreaterThan(calls));
  });

  it('says what keeps the desk from trading on live figures', () => {
    const account = (patch: Partial<Account>) => ({ connected: true, ...patch }) as Account;
    expect(linkProblem(null, false)?.title).toBe('Engine unreachable');
    expect(linkProblem(account({ connected: false, mode: 'paper', simulated: false }), true)).toMatchObject({ title: 'IBKR disconnected', action: { label: 'Reconnect the demo account' } });
    expect(linkProblem(account({}), true)).toBeNull();
  });

  it('says when the demo account opens in the place of the live one cut off, then that it is opening', () => {
    const cut = (paperAt?: number | null) => linkProblem({ connected: false, mode: 'live', simulated: false, paperAt } as Account, true)!.detail;
    expect(cut()).toBe('Prices frozen, no order can be sent.');
    expect(cut(new Date(2026, 10, 12, 14, 32).getTime())).toBe('Prices frozen, no order can be sent. Demo account opens at 14:32.');
    expect(cut(null)).toBe('Prices frozen, no order can be sent. Opening the demo account…');
  });

  it('says when the Simulation opens in the place of the demo account cut off too, or why it did not and when it is tried again', () => {
    const at = new Date(2026, 10, 12, 14, 41).getTime();
    const cut = (mode: 'live' | 'paper', outage: Partial<Account>) => linkProblem({ connected: false, mode, simulated: false, ...outage } as Account, true)!.detail.replace('Prices frozen, no order can be sent. ', '');
    expect(cut('live', { simAt: null })).toBe('Opening the Simulation…');
    expect(cut('paper', { simAt: at })).toBe('Simulation opens at 14:41.');
    const noSim = 'The Simulation needs free Alpaca keys.';
    expect(cut('live', { paperAt: at, noSim })).toBe('Neither the demo account nor the Simulation opened. The Simulation needs free Alpaca keys. Next try at 14:41.');
    expect(cut('live', { paperAt: null, noSim })).toBe('Neither the demo account nor the Simulation opened. The Simulation needs free Alpaca keys. Opening the demo account…');
    expect(cut('paper', { simAt: at, noSim: 'Alpaca unreachable, keys not checked: fetch failed' })).toBe('The Simulation did not open. Alpaca unreachable, keys not checked: fetch failed. Next try at 14:41.');
  });

  it('loads the page again when the demo account takes the live one’s place, and on the way back; never on another change', () => {
    let push: (data: unknown) => void = () => undefined;
    vi.spyOn(api, 'listen').mockImplementation((event, onData) => {
      if (event === STREAM_EVENT.account) push = onData as typeof push;
      return () => undefined;
    });
    const reload = vi.fn();
    vi.stubGlobal('location', { reload });
    const told = (patch: Partial<Account>) =>
      ({
        mode: 'live', connected: true, baseCurrency: 'EUR', nav: 1, grossPositionValue: 0, dayPnl: 0, openRiskPct: 0, marginCushion: 1,
        fxToBase: { EUR: 1, USD: 1, HKD: 1 }, positions: [], orders: [], tradesToday: 0, observation: null, ...patch,
      });
    // What the page shows, and how many times it loaded again, after each account told.
    const after = (...accounts: Partial<Account>[]) => {
      reload.mockClear();
      const { result, unmount } = renderHook(() => useAccount());
      for (const each of accounts) act(() => push(told(each)));
      const shown = [result.current.account?.mode, result.current.account?.standIn, reload.mock.calls.length];
      unmount();
      return shown;
    };
    // The live account's figures stay on screen until the page is back, which asks only once.
    expect(after({ connected: false }, { mode: 'paper', standIn: 'cut' }, { mode: 'paper', standIn: 'cut' })).toEqual(['live', undefined, 1]);
    expect(after({ mode: 'paper', standIn: 'back' }, {})).toEqual(['paper', 'back', 1]);
    // Opened on it, told the live one is back, then kept: nothing typed is lost.
    expect(after({ mode: 'paper', standIn: 'cut' }, { mode: 'paper', standIn: 'back' }, { mode: 'paper' })).toEqual(['paper', undefined, 0]);
    // The Simulation in the demo account's place, a paper account as well: loaded again all the same.
    expect(after({ mode: 'paper', connected: false, standIn: 'cut' }, { mode: 'paper', simulated: true, standIn: 'cut' })).toEqual(['paper', 'cut', 1]);
    // A pick of the trader's loads the page by itself (AccountSwitcher, Onboarding).
    expect(after({}, { mode: 'paper' })).toEqual(['paper', undefined, 0]);
  });

  it('reads the trades every 15 s, reloads on demand, and says when they did not load', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let ok = true;
    const fetch = vi.fn(async () => (ok ? json([{ id: 't1' }]) : json({ error: 'The engine is down.' }, 500)));
    vi.stubGlobal('fetch', fetch);
    const { result, unmount } = renderHook(() => useTrades());
    await waitFor(() => expect(result.current.trades).toEqual([{ id: 't1' }]));
    ok = false;
    await act(async () => void (await vi.advanceTimersByTimeAsync(15_000)));
    await waitFor(() => expect(result.current.error).toBe('Trades not loaded: The engine is down.'));
    const calls = fetch.mock.calls.length;
    act(() => result.current.reload());
    await waitFor(() => expect(fetch.mock.calls.length).toBeGreaterThan(calls));
    unmount();
  });

  it('shares the rules between every view, asks for them once, and keeps the error of a refused change', async () => {
    const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
      if (!init?.method) return json([{ id: 'r1', text: 'No more than three trades', status: 'adopted' }]);
      if (init.method === 'POST') return json([{ id: 'r1', text: 'No more than three trades', status: 'adopted' }, { id: 'r2', text: 'Stop before sending', status: 'adopted' }], 201);
      return json({ error: 'A retired rule can no longer change this way.' }, 409);
    });
    vi.stubGlobal('fetch', fetch);
    const one = renderHook(() => useRules());
    const two = renderHook(() => useRules());
    await waitFor(() => expect(one.result.current.rules).toHaveLength(1));
    expect(two.result.current.rules).toHaveLength(1);
    expect(fetch).toHaveBeenCalledTimes(1);
    await act(async () => void (await one.result.current.add('Stop before sending')));
    expect(two.result.current.rules).toHaveLength(2);
    await act(async () => void (await one.result.current.decide('r1', 'adopted').catch(() => undefined)));
    expect(two.result.current.error).toBe('A retired rule can no longer change this way.');
    expect(fetch.mock.calls.at(-1)![0]).toBe(`${API.rules}/r1`);
  });
});
