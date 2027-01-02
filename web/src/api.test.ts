import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACCOUNT_HEADER, API, BEAT_MS } from '../../shared/api.ts';
import { ACCOUNT_MOVED, ApiError, closeSession, deleteJson, ENGINE_DOWN, errorText, getJson, listen, listenBars, patchJson, postJson, putJson, SESSION_CLOSED, SESSION_LOST, showAccount, showList } from './api.ts';

// The page's one stream, as the browser's EventSource: every instance kept, its listeners callable by the test.
class FakeEventSource {
  static all: FakeEventSource[] = [];
  static CLOSED = 2;
  closed = false;
  readyState = 1;
  handlers = new Map<string, ((event: { data: string }) => void)[]>();
  url: string;
  constructor(url: string) {
    this.url = url;
    FakeEventSource.all.push(this);
  }
  addEventListener(event: string, handler: (event: { data: string }) => void) {
    this.handlers.set(event, [...(this.handlers.get(event) ?? []), handler]);
  }
  emit(event: string, data?: unknown) {
    for (const handler of this.handlers.get(event) ?? []) handler({ data: JSON.stringify(data ?? null) });
  }
  close() {
    this.closed = true;
  }
}
const live = () => FakeEventSource.all.filter((s) => !s.closed);

describe('API client', () => {
  let events: string[];
  beforeEach(() => {
    events = [];
    const target = new EventTarget();
    for (const name of [SESSION_LOST, SESSION_CLOSED]) target.addEventListener(name, () => events.push(name));
    vi.stubGlobal('window', target);
    vi.stubGlobal('EventSource', FakeEventSource);
    FakeEventSource.all = [];
  });
  afterEach(() => vi.unstubAllGlobals());

  it('reads JSON, nothing from a 204, and the error the engine gave, or its status when it gave none', async () => {
    const answers = [
      new Response(JSON.stringify([1, 2])),
      new Response(null, { status: 204 }),
      new Response(JSON.stringify({ error: 'List not found.' }), { status: 404 }),
      new Response('<html>', { status: 502 }),
    ];
    const fetch = vi.fn(async () => answers.shift()!);
    vi.stubGlobal('fetch', fetch);
    expect(await getJson('/api/x')).toEqual([1, 2]);
    expect(await postJson('/api/x', { a: 1 })).toBeUndefined();
    expect(fetch.mock.calls[1]).toEqual(['/api/x', expect.objectContaining({ method: 'POST', body: '{"a":1}', headers: { 'content-type': 'application/json' } })]);
    const missing = await putJson('/api/x', {}).catch((e: unknown) => e);
    expect(missing).toBeInstanceOf(ApiError);
    expect(missing).toMatchObject({ status: 404, message: 'List not found.' });
    expect(errorText(missing)).toBe('List not found.');
    await expect(patchJson('/api/x', {})).rejects.toThrow('The engine answered 502.');
    expect(errorText(new TypeError('fetch failed'))).toBe(ENGINE_DOWN);
  });

  it('tells the account on screen with each write, and says when the engine is on another', async () => {
    const answers = [new Response(null, { status: 204 }), new Response(JSON.stringify({ error: 'Nothing was sent.', accountMoved: true }), { status: 409 }), new Response(JSON.stringify({ error: 'Reload this page first.' }), { status: 409 })];
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => answers.shift()!);
    vi.stubGlobal('fetch', fetch);
    const moved: unknown[] = [];
    window.addEventListener(ACCOUNT_MOVED, (event) => moved.push((event as CustomEvent).detail));
    showAccount('sim');
    await deleteJson('/api/orders/1');
    expect(fetch.mock.calls[0]![1].headers).toEqual({ [ACCOUNT_HEADER]: 'sim' });
    showAccount('paper');
    await expect(patchJson('/api/orders/1', { price: 1 })).rejects.toThrow('Nothing was sent.');
    expect(fetch.mock.calls[1]![1].headers).toEqual({ 'content-type': 'application/json', [ACCOUNT_HEADER]: 'paper' });
    await expect(deleteJson('/api/orders/1')).rejects.toThrow('Reload this page first.');
    expect(moved).toEqual(['Nothing was sent.']);
  });

  it('says the session is lost on a 401 from any route but the session’s own, and says when it closes it', async () => {
    const unauthorized = (url: string) => Object.defineProperty(new Response(JSON.stringify({ error: 'Sign in.' }), { status: 401 }), 'url', { value: url });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => unauthorized(url)));
    await expect(getJson(API.trades)).rejects.toThrow('Sign in.');
    await expect(deleteJson(API.session)).rejects.toThrow();
    expect(events).toEqual([SESSION_LOST]);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })));
    await closeSession();
    expect(events).toEqual([SESSION_LOST, SESSION_CLOSED]);
  });

  it('opens one stream for every listener, routes each event, tells a failure, and closes it with the last listener', () => {
    const account: unknown[] = [];
    const quotes: unknown[] = [];
    const failed = vi.fn();
    const stopAccount = listen('account', (data) => account.push(data), failed);
    const stopQuotes = listen('quotes', (data) => quotes.push(data));
    expect(live()).toHaveLength(1);
    const [source] = live();
    expect(source!.url).toBe(API.liveStream);
    source!.emit('account', { nav: 1 });
    source!.emit('quotes', [{ symbol: 'AIR' }]);
    source!.emit('error');
    expect(account).toEqual([{ nav: 1 }]);
    expect(quotes).toEqual([[{ symbol: 'AIR' }]]);
    expect(failed).toHaveBeenCalledTimes(1);
    stopAccount();
    expect(live()).toHaveLength(1);
    stopQuotes();
    expect(live()).toHaveLength(0);
  });

  it('takes a stream gone silent for an engine gone, says so and opens it again; one refused too, until the engine is back', () => {
    vi.useFakeTimers();
    const failed = vi.fn();
    const stop = listen('account', () => undefined, failed);
    // An engine that sends no beat is not watched.
    vi.advanceTimersByTime(10 * BEAT_MS);
    expect(failed).not.toHaveBeenCalled();
    const [first] = live();
    for (let i = 0; i < 4; i++) {
      first!.emit('beat');
      vi.advanceTimersByTime(BEAT_MS);
    }
    expect(live()).toEqual([first]);
    vi.advanceTimersByTime(2 * BEAT_MS);
    expect(failed).toHaveBeenCalledTimes(1);
    const [second] = live();
    expect(second).not.toBe(first);
    // Refused: the browser gives up on it.
    second!.readyState = FakeEventSource.CLOSED;
    second!.emit('error');
    expect(failed).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(3_000);
    const [third] = live();
    expect(third).not.toBe(second);
    // Cut, not refused: the browser opens it again itself.
    third!.emit('error');
    vi.advanceTimersByTime(10 * BEAT_MS);
    expect(live()).toEqual([third]);
    // No listener left: nothing opens again.
    third!.emit('beat');
    stop();
    vi.advanceTimersByTime(10 * BEAT_MS);
    expect(live()).toHaveLength(0);
    vi.useRealTimers();
  });

  it('opens the stream again with the bars of the chart on screen, and without them once the chart leaves', () => {
    const stopAccount = listen('account', () => undefined);
    const bars: unknown[] = [];
    const stopBars = listenBars('symbol=AIR&period=5m', (bar) => bars.push(bar), 'bar');
    expect(live().map((s) => s.url)).toEqual([`${API.liveStream}?symbol=AIR&period=5m`]);
    live()[0]!.emit('bar', { close: 152 });
    expect(bars).toEqual([{ close: 152 }]);
    stopBars();
    expect(live().map((s) => s.url)).toEqual([API.liveStream]);
    stopAccount();
  });

  it('opens the stream again with the list open, for the engine to quote its stocks', () => {
    const stopAccount = listen('account', () => undefined);
    const stopBars = listenBars('symbol=AIR&period=5m', () => undefined, 'bar');
    showList('semis 1');
    expect(live().map((s) => s.url)).toEqual([`${API.liveStream}?symbol=AIR&period=5m&list=semis+1`]);
    showList(null);
    expect(live().map((s) => s.url)).toEqual([`${API.liveStream}?symbol=AIR&period=5m`]);
    stopBars();
    stopAccount();
  });
});
