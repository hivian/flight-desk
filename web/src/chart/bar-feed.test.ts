import type { KLineData, Period as KPeriod } from 'klinecharts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { barsQuery, createBarFeed, kPeriodOf, toKLine } from './bar-feed.ts';

class FakeEventSource {
  static all: FakeEventSource[] = [];
  closed = false;
  handlers = new Map<string, ((event: { data: string }) => void)[]>();
  url: string;
  constructor(url: string) {
    this.url = url;
    FakeEventSource.all.push(this);
  }
  addEventListener(event: string, handler: (event: { data: string }) => void) {
    this.handlers.set(event, [...(this.handlers.get(event) ?? []), handler]);
  }
  emit(event: string, data: unknown) {
    for (const handler of this.handlers.get(event) ?? []) handler({ data: JSON.stringify(data) });
  }
  close() {
    this.closed = true;
  }
}

const bar = (time: number, close: number) => ({ time, open: close, high: close, low: close, close, volume: 1 });
const FIVE: KPeriod = kPeriodOf('5m');

describe('bar feed', () => {
  let current: { ticker: string | undefined; period: KPeriod | null };
  let events: { loaded: string[]; errors: string[]; prices: [string, number][] };
  const feed = () =>
    createBarFeed({
      current: () => current,
      session: () => 'regular',
      onLoaded: (dataset) => events.loaded.push(dataset),
      onLoadError: (message) => events.errors.push(message),
      onLastPrice: (symbol, price) => events.prices.push([symbol, price]),
    });
  const load = (type: 'init' | 'forward' | 'backward' | 'update', timestamp: number | null = null, ticker = 'AIR') =>
    new Promise<[KLineData[], unknown]>((resolve) => {
      void feed().getBars({ type, timestamp, symbol: { ticker } as never, period: FIVE, callback: (data, more) => resolve([data, more]) });
    });

  beforeEach(() => {
    current = { ticker: 'AIR', period: FIVE };
    events = { loaded: [], errors: [], prices: [] };
    vi.stubGlobal('window', new EventTarget());
    vi.stubGlobal('EventSource', FakeEventSource);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('writes the query of a chart, its session and its page', () => {
    expect(barsQuery('AIR', '5m')).toBe('symbol=AIR&period=5m');
    expect(barsQuery('ES1!', '1D', 100, 'extended')).toBe('symbol=ES1!&period=1D&to=100&session=extended');
    expect(toKLine(bar(5, 1))).toEqual({ timestamp: 5, open: 1, high: 1, low: 1, close: 1, volume: 1 });
  });

  it('loads the first bars with the last price, then older pages, and nothing the chart does not page', async () => {
    const fetch = vi.fn(async (_url: string) => new Response(JSON.stringify([bar(1, 150), bar(2, 151)])));
    vi.stubGlobal('fetch', fetch);
    const [first, more] = await load('init');
    expect(first.map((b) => b.close)).toEqual([150, 151]);
    expect(more).toEqual({ forward: true, backward: false });
    expect(events).toMatchObject({ loaded: ['AIR|5m'], prices: [['AIR', 151]] });
    await load('forward', 1);
    expect(fetch.mock.calls[1]![0]).toBe('/api/bars?symbol=AIR&period=5m&to=1');
    expect(await load('backward')).toEqual([[], false]);
    expect(await load('update')).toEqual([[], false]);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('says why the bars did not load, and forgets an answer for a chart no longer on screen', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'IBKR does not answer' }), { status: 503 })));
    await load('init');
    expect(events.errors).toEqual(['IBKR does not answer']);
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('fetch failed'))));
    await load('init');
    expect(events.errors.at(-1)).toMatch(/the engine is not answering\./);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify([bar(1, 150)]))));
    current = { ticker: 'TTE', period: FIVE };
    let called = false;
    await feed().getBars({ type: 'init', timestamp: null, symbol: { ticker: 'AIR' } as never, period: FIVE, callback: () => (called = true) });
    expect(called).toBe(false);
  });

  // One chart's loader, its answers kept as they come: `failing` refuses the pages before the first bar.
  function scrolled() {
    vi.useFakeTimers();
    const state = { failing: true, answer: [bar(1, 150)] };
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => (state.failing ? new Response(JSON.stringify({ error: 'IBKR does not answer' }), { status: 503 }) : new Response(JSON.stringify(state.answer))));
    vi.stubGlobal('fetch', fetch);
    const loader = feed();
    const ask = (type: 'init' | 'forward') => {
      const got: [KLineData[], unknown][] = [];
      void loader.getBars({ type, timestamp: type === 'forward' ? 100 : null, symbol: { ticker: 'AIR' } as never, period: FIVE, callback: (data, more) => got.push([data, more]) });
      return got;
    };
    return { state, fetch, ask };
  }

  it('lets the chart ask again for a page that failed, after a wait that grows to 15 seconds, short again once one came', async () => {
    const { state, ask } = scrolled();
    for (const wait of [2_000, 4_000, 8_000, 15_000, 15_000]) {
      const got = ask('forward');
      await vi.advanceTimersByTimeAsync(wait - 1);
      expect(got).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(got).toEqual([[[], true]]);
    }
    // Nothing is said over the bars on screen, which still stand.
    expect(events.errors).toEqual([]);

    state.failing = false;
    const page = ask('forward');
    await vi.advanceTimersByTimeAsync(0);
    expect(page).toEqual([[[toKLine(bar(1, 150))], { forward: true }]]);
    state.failing = true;
    const again = ask('forward');
    await vi.advanceTimersByTimeAsync(2_000);
    expect(again).toEqual([[[], true]]);
  });

  it('ends the history on an empty answer alone', async () => {
    const { state, ask } = scrolled();
    Object.assign(state, { failing: false, answer: [] });
    const got = ask('forward');
    await vi.advanceTimersByTimeAsync(0);
    expect(got).toEqual([[[], { forward: false }]]);
  });

  it('gives up an answer that never comes, past the wait the engine gives the broker', async () => {
    const { fetch, ask } = scrolled();
    const late = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(late.signal);
    fetch.mockImplementation((_url, init) => new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('late', 'TimeoutError')))));
    const got = ask('forward');
    expect(timeout).toHaveBeenCalledWith(45_000);
    late.abort();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(got).toEqual([[[], true]]);
    timeout.mockRestore();
  });

  it('forgets a page asked before the chart loaded again: neither its bars nor its failure reach the new ones', async () => {
    const { state, fetch, ask } = scrolled();
    // Failed, then waiting to be asked again when the hours change.
    const failed = ask('forward');
    await vi.advanceTimersByTimeAsync(500);
    state.failing = false;
    ask('init');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(failed).toEqual([]);
    // Answered once the chart has already loaded again.
    let answer!: (response: Response) => void;
    fetch.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    const late = ask('forward');
    const fresh = ask('init');
    await vi.advanceTimersByTimeAsync(0);
    answer(new Response(JSON.stringify([bar(50, 1)])));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(late).toEqual([]);
    expect(fresh).toHaveLength(1);
    // The feed itself asks for nothing: four asked by the chart, four sent.
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it('follows the live bars of the chart on screen and stops with it', () => {
    const bars: KLineData[] = [];
    const loader = feed();
    loader.subscribeBar!({ symbol: { ticker: 'AIR' } as never, period: FIVE, callback: (b) => bars.push(b) });
    const source = FakeEventSource.all.at(-1)!;
    expect(source.url).toBe('/api/live/stream?symbol=AIR&period=5m');
    source.emit('bar', bar(3, 152));
    expect(bars.map((b) => b.close)).toEqual([152]);
    expect(events.prices).toEqual([['AIR', 152]]);
    loader.unsubscribeBar!({} as never);
    expect(source.closed).toBe(true);
  });
});
