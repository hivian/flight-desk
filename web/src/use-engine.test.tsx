// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { API } from '../../shared/api.ts';
import type { Account } from '../../shared/schemas.ts';
import { engineRetrying, linkProblem, useEngineData, useEngineSetup } from './use-engine.ts';
import { useRules } from './use-rules.ts';
import { useTrades } from './trades/use-trades.ts';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('engine data in the page', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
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
    expect(linkProblem(account({ connected: false, mode: 'paper', simulated: false }), true)).toMatchObject({ title: 'IBKR disconnected', action: { label: 'Reconnect the paper account' } });
    expect(linkProblem(account({}), true)).toBeNull();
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
