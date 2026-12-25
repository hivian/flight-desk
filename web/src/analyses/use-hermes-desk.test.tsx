// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChartAnalysis } from '../../../shared/schemas.ts';
import type * as Api from '../api.ts';
import type * as Engine from '../use-engine.ts';
import { useHermesDesk } from './use-hermes-desk.ts';

const streamed = vi.hoisted(() => ({ handlers: new Map<string, (data: unknown) => void>() }));
vi.mock('../api.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof Api>()),
  listen: (event: string, onData: (data: unknown) => void) => {
    streamed.handlers.set(event, onData);
    return () => streamed.handlers.delete(event);
  },
}));

vi.mock('../use-engine.ts', async (importOriginal) => ({ ...(await importOriginal<typeof Engine>()), ENGINE_RETRY_MS: 20 }));

const analysis = (id: string, symbol: string, answeredAt: number): ChartAnalysis => ({ id, symbol, period: '15m', status: 'done', drawingIds: [`${id}-line`], answeredAt }) as unknown as ChartAnalysis;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('the analysis shown on the chart', () => {
  // The engine: the analyses of each symbol, the newest first, and the preferences it keeps.
  let kept: ChartAnalysis[];
  let prefs: unknown;
  beforeEach(() => {
    const before = Date.now() - 60_000;
    kept = [analysis('new', 'AIR', before), analysis('old', 'AIR', before - 60_000), analysis('other', 'NVDA', before)];
    prefs = undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url.includes('/prefs/')) {
          if (init?.method === 'PUT') prefs = JSON.parse(init.body as string);
          return init?.method === 'PUT' ? new Response(null, { status: 204 }) : prefs === undefined ? json({ error: 'None.' }, 404) : json(prefs);
        }
        if (init?.method === 'DELETE') {
          kept = kept.filter((a) => !url.endsWith(`/${a.id}`));
          return new Response(null, { status: 204 });
        }
        return json(kept.filter((a) => a.symbol === new URL(url, 'http://desk').searchParams.get('symbol')));
      }),
    );
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  const reloadDrawings = vi.fn();
  const desk = async (draws: boolean, symbol = 'AIR') => {
    reloadDrawings.mockClear();
    const hook = renderHook(({ shown }: { shown: string }) => useHermesDesk(shown, reloadDrawings, draws), { initialProps: { shown: symbol } });
    await waitFor(() => expect(hook.result.current.analyses.list).not.toBeNull());
    return hook;
  };

  it('is the one picked on each symbol, left for another and come back to; the others\' drawings stay off', async () => {
    const { result, rerender } = await desk(true);
    expect(result.current.shownAnalysisId).toBe('new');
    act(() => result.current.pickAnalysis('old'));
    expect(result.current.shownAnalysisId).toBe('old');
    expect(result.current.hiddenDrawingIds).toEqual(['new-line']);
    rerender({ shown: 'NVDA' });
    await waitFor(() => expect(result.current.shownAnalysisId).toBe('other'));
    rerender({ shown: 'AIR' });
    await waitFor(() => expect(result.current.shownAnalysisId).toBe('old'));
  });

  it('is the one opened from a banner on another symbol, once that symbol is on screen', async () => {
    const { result, rerender } = await desk(false);
    act(() => result.current.openAnalysis('NVDA', 'other'));
    expect(result.current.shownAnalysisId).toBeNull();
    rerender({ shown: 'NVDA' });
    await waitFor(() => expect(result.current.shownAnalysisId).toBe('other'));
  });

  it('is the one opened from a banner even when a later one is there, until the next answer', async () => {
    const { result, rerender } = await desk(true, 'NVDA');
    act(() => result.current.openAnalysis('AIR', 'old'));
    rerender({ shown: 'AIR' });
    await waitFor(() => expect(result.current.analyses.list?.[0]?.symbol).toBe('AIR'));
    expect(result.current.shownAnalysisId).toBe('old');
    act(() => streamed.handlers.get('analysis')!(analysis('fresh', 'AIR', Date.now() + 60_000)));
    expect(result.current.shownAnalysisId).toBe('fresh');
  });

  // A failure, or a plain reply, has nothing to show: opening it left the chart without the analysis picked, for good.
  it.each([
    ['a failure', { status: 'failed' }],
    ['a reply without drawings', { drawingIds: [] }],
  ] as const)('stays the one picked when %s is opened from its banner', async (_, change) => {
    const { result } = await desk(false);
    act(() => result.current.pickAnalysis('old'));
    act(() => streamed.handlers.get('analysis')!({ ...analysis('fresh', 'AIR', Date.now()), ...change }));
    act(() => result.current.openAnalysis('AIR', 'fresh'));
    expect(result.current.shownAnalysisId).toBe('old');
    await waitFor(() => expect(prefs).toMatchObject({ AIR: { id: 'old' } }));
  });

  // 25 Dec. 2026: a question typed while looking at his drawings took them off the chart.
  it('stays as it is when a plain reply comes, his drawings landing by themselves or not', async () => {
    const { result } = await desk(true);
    const reply = (id: string) => act(() => streamed.handlers.get('analysis')!({ ...analysis(id, 'AIR', Date.now() + 60_000), drawingIds: [] }));
    reply('first reply');
    expect(result.current.shownAnalysisId).toBe('new');
    act(() => result.current.pickAnalysis('old'));
    reply('second reply');
    expect(result.current.shownAnalysisId).toBe('old');
    act(() => result.current.pickAnalysis(null));
    reply('third reply');
    expect(result.current.shownAnalysisId).toBeNull();
  });

  it('is the one opened from its notification, the engine out of reach as its symbol comes on screen', async () => {
    const engine = fetch;
    let refused = 0;
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => (url.includes('symbol=') && refused++ === 0 ? Promise.reject(new TypeError('Network error')) : engine(url, init)));
    const { result } = renderHook(() => useHermesDesk('AIR', reloadDrawings, false));
    act(() => result.current.openAnalysis('AIR', 'old'));
    await waitFor(() => expect(result.current.shownAnalysisId).toBe('old'));
    expect(result.current.analyses.error).toBeNull();
  });

  it('is the one picked on another device later, after a deleted one was opened from its notification', async () => {
    const { result } = await desk(false);
    act(() => result.current.openAnalysis('AIR', 'deleted'));
    await waitFor(() => expect((fetch as ReturnType<typeof vi.fn>).mock.calls.filter(([url]) => String(url).includes('symbol='))).toHaveLength(2));
    await act(async () => {});
    kept = [analysis('fresh', 'AIR', Date.now()), ...kept];
    prefs = { AIR: { id: 'fresh', at: Date.now() } };
    act(() => void window.dispatchEvent(new Event('focus')));
    await waitFor(() => expect(result.current.shownAnalysisId).toBe('fresh'));
  });

  it('is found on the engine without losing a question sent meanwhile', async () => {
    prefs = { AIR: { id: 'old', at: Date.now() } };
    const { result } = await desk(false);
    await waitFor(() => expect(result.current.shownAnalysisId).toBe('old'));
    const engine = fetch;
    let answer = () => {};
    // The read leaves before the question, and its answer comes after.
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        const question = { ...analysis('question', 'AIR', 0), status: 'pending', answeredAt: null } as ChartAnalysis;
        kept = [question, ...kept];
        return json(question, 201);
      }
      const response = await engine(url, init);
      if (url.includes('symbol=')) await new Promise<void>((resolve) => (answer = resolve));
      return response;
    });
    kept = [analysis('fresh', 'AIR', Date.now()), ...kept];
    prefs = { AIR: { id: 'fresh', at: Date.now() } };
    act(() => void window.dispatchEvent(new Event('focus')));
    await waitFor(() => expect(result.current.shownAnalysisId).toBeNull());
    await act(async () => {});
    const early = answer;
    await act(() => result.current.analyses.ask({ symbol: 'AIR' } as Parameters<typeof result.current.analyses.ask>[0]));
    await act(async () => early());
    await waitFor(() => {
      answer();
      expect(result.current.shownAnalysisId).toBe('fresh');
    });
    expect(result.current.analyses.list!.map((a) => a.id)).toEqual(['question', 'fresh', 'new', 'old']);
  });

  it('is the one picked by hand while the one opened was still awaited', async () => {
    const { result } = await desk(false);
    act(() => result.current.openAnalysis('AIR', 'fresh'));
    act(() => result.current.pickAnalysis('old'));
    act(() => streamed.handlers.get('analysis')!(analysis('fresh', 'AIR', Date.now())));
    expect(result.current.shownAnalysisId).toBe('old');
  });

  it('is the one opened from its notification on a page that slept through two answers, the engine out of reach at first', async () => {
    const { result } = await desk(true);
    kept = [analysis('second', 'AIR', Date.now()), analysis('first', 'AIR', Date.now() - 1000), ...kept];
    const engine = fetch;
    let refused = 0;
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => (url.includes('symbol=') && refused++ === 0 ? Promise.reject(new TypeError('Network error')) : engine(url, init)));
    act(() => result.current.openAnalysis('AIR', 'first'));
    await waitFor(() => expect(result.current.shownAnalysisId).toBe('first'));
    await waitFor(() => expect(prefs).toMatchObject({ AIR: { id: 'first' } }));
    expect(reloadDrawings).toHaveBeenCalledTimes(1);
  });

  it.each(['asked elsewhere', 'asked here'])('is the one picked on another device, answered while this page slept, its drawings asked for (%s)', async (asked) => {
    prefs = { AIR: { id: 'old', at: Date.now() } };
    const before = kept;
    if (asked === 'asked here') kept = [{ ...analysis('fresh', 'AIR', 0), status: 'pending', answeredAt: null }, ...before];
    const { result } = await desk(false);
    await waitFor(() => expect(result.current.shownAnalysisId).toBe('old'));
    kept = [analysis('fresh', 'AIR', Date.now()), ...before];
    prefs = { AIR: { id: 'fresh', at: Date.now() } };
    act(() => void window.dispatchEvent(new Event('focus')));
    await waitFor(() => expect(result.current.shownAnalysisId).toBe('fresh'));
    expect(reloadDrawings).toHaveBeenCalledTimes(1);
  });

  it('is as if nothing had been picked once the one picked is deleted', async () => {
    const { result } = await desk(true);
    act(() => result.current.pickAnalysis('old'));
    await act(() => result.current.analyses.remove(kept[1]!, () => {}));
    expect(result.current.shownAnalysisId).toBe('new');
  });

  it('gives way to an answer come since when his drawings land by themselves, the desk open or closed; stays otherwise', async () => {
    const answer = analysis('fresh', 'AIR', Date.now() + 60_000);
    const asking = await desk(false);
    act(() => asking.result.current.pickAnalysis('old'));
    act(() => streamed.handlers.get('analysis')!(answer));
    expect(asking.result.current.shownAnalysisId).toBe('old');
    await waitFor(() => expect(prefs).toMatchObject({ AIR: { id: 'old' } }));
    asking.unmount();

    kept = [answer, ...kept];
    expect((await desk(false)).result.current.shownAnalysisId).toBe('old');
    cleanup();
    expect((await desk(true)).result.current.shownAnalysisId).toBe('fresh');
  });

  it.each([-180_000, 180_000])("hides the last answer until the next one, whatever this device's clock says (%i ms off the engine's)", async (off) => {
    const engineNow = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(engineNow + off);
    kept = [analysis('last', 'AIR', engineNow)];
    const { result } = await desk(true);
    expect(result.current.shownAnalysisId).toBe('last');
    act(() => result.current.pickAnalysis(null));
    expect(result.current.shownAnalysisId).toBeNull();
    act(() => streamed.handlers.get('analysis')!(analysis('next', 'AIR', engineNow + 60_000)));
    expect(result.current.shownAnalysisId).toBe('next');
  });
});
