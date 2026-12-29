import websocket from '@fastify/websocket';
import Fastify from 'fastify';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Bar, Period, Quote, ScanCode, WatchItem } from '../../../shared/schemas.ts';
import { deskTimeZone, setDeskTimeZone } from '../../../shared/time.ts';
import { alpacaDailyBars, bucketOf, createAlpacaMarket, createAlpacaStream, POLL_MS, sessionOf, usMarket } from './alpaca-market.ts';
import { registerAnalysisTools, type AnalysisDesk } from '../mcp/analysis-tools.ts';
import { fakeServer } from '../mcp/fake-mcp-server.ts';
import { SimulatedBroker, SIM_CASH_USD, type SimBook } from './simulated-broker.ts';
import type { BrokerExecution } from './gateway.ts';

// Friday 18 Dec. 2026, 11:02 in New York: the stream's minutes are those of 10:47, the plan's 15 minutes late.
const NOW = Date.parse('2026-12-18T16:02:00Z');
const now = () => NOW;
const log = () => undefined;
const AAPL: WatchItem = { symbol: 'AAPL', currency: 'USD', primaryExchange: 'NASDAQ' };
const MSFT: WatchItem = { symbol: 'MSFT', currency: 'USD', primaryExchange: 'NASDAQ' };
const NVDA: WatchItem = { symbol: 'NVDA', currency: 'USD', primaryExchange: 'NASDAQ' };
const MC: WatchItem = { symbol: 'MC', currency: 'EUR', primaryExchange: 'SBF' };

class FakeSocket {
  sent: { action: string; trades?: string[] }[] = [];
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.onclose?.();
  }
  hear(...messages: unknown[]) {
    this.onmessage?.({ data: JSON.stringify(messages) });
  }
}

const raw = (t: string, o: number, h: number, l: number, c: number, v: number) => ({ t, o, h, l, c, v });

// Alpaca's REST, as far as the market reads it: snapshots of the stocks it knows, bars newest first.
function fakeAlpaca(prices: Record<string, number>, bars: Record<string, ReturnType<typeof raw>[]> = {}) {
  const asked: URL[] = [];
  const fetcher = (async (input: URL) => {
    asked.push(input);
    const symbols = (input.searchParams.get('symbols') ?? '').split(',');
    if (input.pathname === '/v2/stocks/snapshots') {
      const body = Object.fromEntries(symbols.filter((s) => s in prices).map((s) => [s, { latestTrade: { p: prices[s], t: '2026-12-18T15:44:59Z' }, prevDailyBar: raw('2026-12-17T05:00:00Z', 1, 1, 1, prices[s]! - 1, 1) }]));
      return Response.json(body);
    }
    if (input.pathname === '/v2/stocks/bars') {
      const limit = Number(input.searchParams.get('limit'));
      return Response.json({ bars: Object.fromEntries(symbols.map((s) => [s, (bars[s] ?? []).slice(0, limit)])), next_page_token: null });
    }
    return new Response('not found', { status: 404 });
  }) as unknown as typeof fetch;
  return { fetcher, asked };
}

function marketOn(socket: FakeSocket, fetcher: typeof fetch, limit = 30) {
  const market = createAlpacaMarket({ key: 'k', secret: 's', now, log, connect: () => socket as unknown as WebSocket, fetcher, limit });
  socket.hear({ T: 'success', msg: 'connected' });
  socket.hear({ T: 'success', msg: 'authenticated' });
  return market;
}

const subscriptions = (socket: FakeSocket) => socket.sent.filter((m) => m.action === 'subscribe' || m.action === 'unsubscribe').map((m) => `${m.action} ${m.trades!.join(',')}`);

describe('Alpaca market data', () => {
  afterEach(() => vi.useRealTimers());

  it('reconnects to the stream after a cut, with a longer wait, and subscribes the same symbols again', async () => {
    // A real WebSocket server standing in for Alpaca's, met by Node's own WebSocket.
    const app = Fastify();
    await app.register(websocket);
    const heard: string[][] = [];
    const sockets: { close: () => void }[] = [];
    app.get('/v2/delayed_sip', { websocket: true }, (socket) => {
      const held = new Set<string>();
      sockets.push(socket);
      const said: string[] = [];
      heard.push(said);
      socket.send(JSON.stringify([{ T: 'success', msg: 'connected' }]));
      socket.on('message', (data: Buffer) => {
        const message = JSON.parse(String(data)) as { action: string; key?: string; trades?: string[] };
        said.push(`${message.action} ${message.trades?.join(',') ?? message.key}`);
        if (message.action === 'auth') return socket.send(JSON.stringify([{ T: 'success', msg: 'authenticated' }]));
        for (const symbol of message.trades ?? []) {
          if (message.action === 'subscribe') held.add(symbol);
          else held.delete(symbol);
        }
        socket.send(JSON.stringify([{ T: 'subscription', trades: [...held], bars: [...held] }]));
      });
    });
    await app.listen({ port: 0, host: '127.0.0.1' });
    const url = `ws://127.0.0.1:${(app.server.address() as AddressInfo).port}/v2/delayed_sip`;
    const states: boolean[] = [];
    const stream = createAlpacaStream({ key: 'k', secret: 's', log, connect: () => new WebSocket(url), onTrade: () => undefined, onMinute: () => undefined, onState: (reconnected) => states.push(reconnected), limit: 2 });
    try {
      stream.want(['AAPL', 'MSFT', 'NVDA']);
      await vi.waitFor(() => expect(stream.streamed()).toEqual(['AAPL', 'MSFT']));
      await vi.waitFor(() => expect(heard[0]).toEqual(['auth k', 'subscribe AAPL,MSFT']));
      expect(stream.state()).toEqual({ state: 'live', problem: null });

      sockets[0]!.close();
      await vi.waitFor(() => expect(stream.state().state).toBe('offline'));
      expect(stream.streamed()).toEqual([]);
      await vi.waitFor(() => expect(stream.streamed()).toEqual(['AAPL', 'MSFT']), { timeout: 3000 });
      // The stream counts a symbol as streamed once it sends the subscription, so the server may not have read it yet.
      await vi.waitFor(() => expect(heard[1]).toEqual(['auth k', 'subscribe AAPL,MSFT']));
      // Live, cut, live again: the second time says it came back.
      expect(states.filter((s) => s)).toEqual([true]);

      // A new order of interest: off first, then on, within the plan's limit.
      stream.want(['NVDA', 'AAPL']);
      await vi.waitFor(() => expect(heard[1]!.slice(2)).toEqual(['unsubscribe MSFT', 'subscribe NVDA']));
      await vi.waitFor(() => expect([...stream.streamed()].sort()).toEqual(['AAPL', 'NVDA']));
    } finally {
      stream.close();
      await app.close();
    }
  });

  it('gives no bars of the company that held a ticker before, and keeps those of a company renamed', async () => {
    const socket = new FakeSocket();
    const day = (date: string, open: number) => raw(`${date}T05:00:00Z`, open, open, open, open, 1);
    // As Alpaca answers (28 Dec. 2026): the company it finds under the ticker over the period asked. SPCX was an ETF
    // until SpaceX took it on 12 June 2026; a period that ends before is the ETF's. META's go back to when it was FB.
    const companies: Record<string, ReturnType<typeof raw>[][]> = {
      SPCX: [[day('2026-06-12', 150), day('2026-06-15', 173)], [day('2026-06-10', 22), day('2026-06-11', 21)]],
      META: [[day('2022-06-08', 194), day('2022-06-09', 184)]],
    };
    const asked: URL[] = [];
    let refused = false;
    const fetcher = (async (input: URL) => {
      asked.push(input);
      const q = input.searchParams;
      if (input.pathname === '/v2/stocks/snapshots') return Response.json(Object.fromEntries(q.get('symbols')!.split(',').map((s) => [s, { latestTrade: { p: 1, t: '2026-12-18T15:44:59Z' } }])));
      if (refused && q.get('sort') === 'asc') return new Response('rate limit exceeded', { status: 429 });
      const symbol = q.get('symbols')!;
      const within = companies[symbol]!.map((bars) => bars.filter((bar) => bar.t >= q.get('start')! && bar.t <= q.get('end')!)).find((bars) => bars.length > 0) ?? [];
      return Response.json({ bars: { [symbol]: (q.get('sort') === 'desc' ? within.toReversed() : within).slice(0, Number(q.get('limit'))) }, next_page_token: null });
    }) as unknown as typeof fetch;
    const market = marketOn(socket, fetcher);
    await market.followAll([{ ...AAPL, symbol: 'SPCX' }, { ...AAPL, symbol: 'META' }]);
    const opens = async (symbol: string, period: Period, to?: number) => (await market.bars(symbol, period, to, 'extended')).map((bar) => bar.open);
    expect(await opens('SPCX', '1D')).toEqual([150, 173]);
    // Refused, the first day is not known: an error, never an empty history.
    refused = true;
    await expect(opens('SPCX', '1D', Date.UTC(2026, 5, 12))).rejects.toThrow('429');
    refused = false;
    expect(await opens('SPCX', '1D', Date.UTC(2026, 5, 12))).toEqual([]);
    expect(await opens('SPCX', '1h', Date.UTC(2026, 5, 11, 20))).toEqual([]);
    // A week is stamped with its Monday, before the first day.
    expect(await opens('SPCX', '1W', Date.UTC(2026, 5, 8))).toEqual([]);
    expect(await opens('SPCX', '1D', Date.UTC(2026, 5, 15))).toEqual([150]);
    expect(await opens('META', '1D', Date.UTC(2022, 5, 9))).toEqual([194]);
    // The first day asked once by stock, its refusal apart.
    expect(asked.filter((url) => url.searchParams.get('sort') === 'asc').map((url) => url.searchParams.get('symbols'))).toEqual(['SPCX', 'SPCX', 'META']);
    market.close();
  });

  describe('a stock traded every minute New York is open, the night, before the bell and after the close too', () => {
    // The week of Christmas 2026, as Alpaca gave NVDA's (read on the 29th): each day from 21:00 the evening before to
    // 20:00, the 24th closed at 13:00 and over at 17:00, the 25th shut, then a weekend. 990 minutes part two sessions
    // (14:30 to 21:00 UTC), two pages of 500 but for ten. LATE was listed on the 22nd, at 150, under a
    // ticker another company held until then, at 22.
    const minutesFrom = (at: string, length: number) => Array.from({ length }, (_, i) => Date.parse(at) + i * 60_000);
    const DAYS = [21, 22, 23, 24, 28];
    const traded = DAYS.flatMap((day) => minutesFrom(`2026-12-${day}T02:00:00Z`, day === 24 ? 1200 : 1380));
    const session = DAYS.flatMap((day) => minutesFrom(`2026-12-${day}T14:30:00Z`, day === 24 ? 210 : 390));
    const LISTED = Date.parse('2026-12-22T05:00:00Z');
    const dense: WatchItem[] = ['NVDA', 'LATE'].map((symbol) => ({ ...AAPL, symbol }));

    // As Alpaca answers (reference/stockbars): the bars of the period asked, a page at a time, `next_page_token` while
    // there are more. A page may be shorter than its limit and not be the last one.
    function denseAlpaca(at: string, { pageOf = 500, refusedFrom = Number.POSITIVE_INFINITY, garbled = false } = {}) {
      const asked: { end: string; limit: string; token: string | null }[] = [];
      const fetcher = (async (input: URL) => {
        const q = input.searchParams;
        const symbols = q.get('symbols')!.split(',');
        if (input.pathname === '/v2/stocks/snapshots') return Response.json(Object.fromEntries(symbols.map((s) => [s, { latestTrade: { p: 1, t: at } }])));
        const [symbol] = symbols as [string];
        const [start, end] = [Date.parse(q.get('start')!), Date.parse(q.get('end')!)];
        const bar = (time: number, price: number) => raw(new Date(time).toISOString(), price, price, price, price, 1);
        // The first day of a company, asked oldest first.
        if (q.get('sort') === 'asc') return Response.json({ bars: { [symbol]: [bar(symbol === 'LATE' ? LISTED : Date.parse('2026-12-21T05:00:00Z'), 1)] }, next_page_token: null });
        asked.push({ end: q.get('end')!, limit: q.get('limit')!, token: q.get('page_token') });
        if (asked.length >= refusedFrom) return new Response('rate limit exceeded', { status: 429 });
        if (asked.length > 100) throw new Error('Pages without end');
        const within = traded.filter((time) => time >= start && time <= end);
        const own = symbol === 'LATE' ? within.filter((time) => time >= LISTED) : within;
        const found = (own.length > 0 ? own : within).map((time) => bar(time, symbol === 'LATE' && time < LISTED ? 22 : 150)).reverse();
        const from = Number(q.get('page_token') ?? 0);
        const to = from + Math.min(Number(q.get('limit')), pageOf);
        const page = found.slice(from, to);
        if (garbled) page[0] = { ...page[0]!, v: null as unknown as number };
        return Response.json({ bars: { [symbol]: page }, next_page_token: to < found.length ? String(to) : null });
      }) as unknown as typeof fetch;
      const market = createAlpacaMarket({ key: 'k', secret: 's', now: () => Date.parse(at), log, connect: () => new FakeSocket() as unknown as WebSocket, fetcher });
      return { market, asked };
    }
    // Page after page as the chart asks them, until one is empty: the start of the history.
    async function backToStart(market: ReturnType<typeof createAlpacaMarket>, symbol: string, period: Period = '1m') {
      const pages = [await market.bars(symbol, period)];
      while (pages[0]!.length > 0) pages.unshift(await market.bars(symbol, period, pages[0]![0]!.time));
      return pages.flat();
    }
    const until = (at: string) => session.filter((time) => time < Date.parse(at));

    it('goes back through every session to the first, a page of extended hours alone never taken for the start', async () => {
      const { market, asked } = denseAlpaca('2026-12-28T19:15:00Z');
      await market.followAll(dense);
      const bars = await backToStart(market, 'NVDA');
      expect(bars.map((bar) => bar.time)).toEqual(until('2026-12-28T19:01:00Z'));
      // Three calls a session: the plan allows 200 a minute.
      expect(asked.length).toBeLessThanOrEqual(3 * DAYS.length);
      // The trader's own seven minutes are made of the same bars.
      expect((await backToStart(market, 'NVDA', '7m'))[0]!.time).toBe(session[0]);
      market.close();
    });

    it('opens on the last session before the bell, when the latest page holds the night alone', async () => {
      // Monday 09:00 in New York.
      const { market } = denseAlpaca('2026-12-28T14:00:00Z');
      await market.followAll(dense);
      expect((await market.bars('NVDA', '1m')).at(-1)!.time).toBe(Date.parse('2026-12-24T17:59:00Z'));
      expect(await backToStart(market, 'NVDA')).toHaveLength(until('2026-12-28T00:00:00Z').length);
      market.close();
    });

    it('misses no minute when Alpaca’s pages are shorter than asked', async () => {
      const { market } = denseAlpaca('2026-12-23T19:15:00Z', { pageOf: 90 });
      await market.followAll(dense);
      expect((await backToStart(market, 'NVDA')).map((bar) => bar.time)).toEqual(until('2026-12-23T19:01:00Z'));
      market.close();
    });

    it('stops at the first session of a company, whoever held its ticker before', async () => {
      const { market } = denseAlpaca('2026-12-28T19:15:00Z');
      await market.followAll(dense);
      const bars = await backToStart(market, 'LATE');
      expect(bars[0]!.time).toBe(Date.parse('2026-12-22T14:30:00Z'));
      expect(new Set(bars.map((bar) => bar.open))).toEqual(new Set([150]));
      market.close();
    });

    it('says a refusal met on the way, never that the history starts there', async () => {
      const { market } = denseAlpaca('2026-12-28T19:15:00Z', { refusedFrom: 2 });
      await market.followAll(dense);
      await expect(market.bars('NVDA', '1m', Date.parse('2026-12-28T14:30:00Z'))).rejects.toThrow(/429/);
      market.close();
    });

    it('says a page it cannot read, never skips it for the one before', async () => {
      const { market } = denseAlpaca('2026-12-28T19:15:00Z', { garbled: true });
      await market.followAll(dense);
      await expect(market.bars('NVDA', '1m')).rejects.toThrow(/expected number/);
      market.close();
    });

    it('reads one bar for the live one, whatever hour it is of', async () => {
      const { market, asked } = denseAlpaca('2026-12-28T14:00:00Z');
      await market.followAll(dense);
      const off = market.onBar('NVDA', '1m', () => undefined);
      await new Promise((resolve) => setImmediate(resolve));
      expect(asked.map(({ limit, token }) => [limit, token])).toEqual([['1', null]]);
      off();
      market.close();
    });

    it('gives Hermes the bars he asks for, and does not tell him the stock starts at the last bell', async () => {
      const { market } = denseAlpaca('2026-12-28T19:15:00Z');
      await market.followAll(dense);
      const { server, call } = fakeServer();
      registerAnalysisTools(server, { bars: market.bars.bind(market), chartSession: () => 'regular' } as unknown as AnalysisDesk);
      const read = (await call('get_bars', { symbol: 'NVDA', period: '1m', count: 500 })) as { bars: unknown[]; history: string };
      expect([read.bars.length, read.history]).toEqual([500, 'more']);
      market.close();
    });
  });

  it('makes the trader’s own interval, and two weeks, of the bars Alpaca has, live as in the history', async () => {
    const socket = new FakeSocket();
    // Newest first, in New York: 9:15 (left out of the regular session), then 9:30 to 10:45.
    const quarters = ['15:45', '15:30', '15:15', '15:00', '14:45', '14:30', '14:15'].map((time, i) => raw(`2026-12-18T${time}:00Z`, 105 - i, 106 - i, 104 - i, 105.5 - i, 10));
    const { fetcher, asked } = fakeAlpaca({ AAPL: 270 }, { AAPL: quarters });
    const market = marketOn(socket, fetcher);
    await market.followAll([AAPL]);
    // The page's first bar is left to the page before it: 10:15 alone here, made of its three quarters of an hour.
    expect(await market.bars('AAPL', '45m')).toEqual([{ time: Date.parse('2026-12-18T15:15:00Z'), open: 103, high: 106, low: 102, close: 105.5, volume: 30 }]);
    await market.bars('AAPL', '2W');
    expect(asked.slice(-2).map((url) => url.searchParams.get('timeframe'))).toEqual(['15Min', '1Week']);

    const seen: Bar[] = [];
    const stop = market.onBar('AAPL', '45m', (bar) => seen.push(bar));
    await vi.waitFor(() => expect(seen.at(-1)).toEqual({ time: Date.parse('2026-12-18T15:15:00Z'), open: 103, high: 106, low: 102, close: 105.5, volume: 30 }), { timeout: 3000 });
    socket.hear({ T: 'b', S: 'AAPL', t: '2026-12-18T15:47:00Z', o: 107, h: 109, l: 107, c: 108, v: 5 });
    await vi.waitFor(() => expect(seen.at(-1)).toMatchObject({ time: Date.parse('2026-12-18T15:15:00Z'), high: 109, close: 108, volume: 35 }), { timeout: 3000 });
    stop();
    market.close();
  });

  it('streams the chart, the positions and the orders first, within the limit, polls the rest and marks it, and prices no foreign stock', async () => {
    vi.useFakeTimers();
    const socket = new FakeSocket();
    const { fetcher, asked } = fakeAlpaca({ AAPL: 270, MSFT: 480, NVDA: 180 });
    const market = marketOn(socket, fetcher, 2);
    await market.followAll([AAPL, MSFT, NVDA, MC]);
    // Only the plain US tickers are asked: MC in euros never reaches Alpaca.
    expect(asked[0]!.searchParams.get('symbols')).toBe('AAPL,MSFT,NVDA');
    expect(market.instruments().map((i) => [i.symbol, i.quotes])).toEqual([
      ['AAPL', 'alpaca'],
      ['MSFT', 'alpaca'],
      ['NVDA', 'alpaca'],
      ['MC', 'unavailable'],
    ]);
    expect(market.quote('MC')).toBeUndefined();
    await expect(market.bars('MC', '1D')).rejects.toThrow(/US stocks/);
    expect(subscriptions(socket)).toEqual(['subscribe AAPL,MSFT']);

    // The chart on NVDA, MC in a list: NVDA takes the first place, MSFT goes to the poll.
    market.quoteOnly(new Set(['NVDA', 'MC', 'AAPL']));
    expect(subscriptions(socket).slice(1)).toEqual(['unsubscribe MSFT', 'subscribe NVDA']);
    socket.hear({ T: 'subscription', trades: ['AAPL', 'NVDA'], bars: ['AAPL', 'NVDA'] });
    expect(market.state()).toEqual({ source: 'alpaca', state: 'live', problem: null, streamed: 2, polled: 1, limit: 2 });

    const quotes: Quote[] = [];
    market.onQuote((quote) => quotes.push(quote));
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(asked.at(-1)!.searchParams.get('symbols')).toBe('MSFT');
    expect(quotes).toEqual([{ symbol: 'MSFT', last: 480, previousClose: 479, session: 'regular', polled: true }]);

    // A streamed trade reaches the desk at the next push, not marked.
    socket.hear({ T: 't', S: 'NVDA', p: 181.25, t: '2026-12-18T15:45:01Z' });
    await vi.advanceTimersByTimeAsync(500);
    expect(quotes.at(-1)).toEqual({ symbol: 'NVDA', last: 181.25, previousClose: 179, session: 'regular' });

    // A plan's refusal is said, in the desk's words.
    socket.hear({ T: 'error', code: 405, msg: 'symbol limit exceeded' });
    expect(market.state().problem).toMatch(/30 symbols/);
    market.close();
  });

  it('builds the live bar on the history’s last bar, from the minute the plan lets REST read: no minute twice, none invented', async () => {
    vi.useFakeTimers();
    const socket = new FakeSocket();
    // The 5-minute bar of 10:45 New York as REST serves it at 11:02: its minutes up to 10:46, the 15 minutes' limit.
    const { fetcher, asked } = fakeAlpaca({ AAPL: 270 }, { AAPL: [raw('2026-12-18T15:45:00Z', 270, 271, 269.5, 270.5, 1000)] });
    const market = marketOn(socket, fetcher);
    await market.followAll([AAPL]);
    const bars: Bar[] = [];
    market.onBar('AAPL', '5m', (bar) => bars.push(bar));
    await vi.advanceTimersByTimeAsync(0);
    expect(asked.at(-1)!.searchParams.get('end')).toBe('2026-12-18T15:46:59.999Z');

    // 10:46 is already in REST's bar: ignored. 10:47 and on join it.
    socket.hear({ T: 'b', S: 'AAPL', ...raw('2026-12-18T15:46:00Z', 270.4, 275, 270.4, 274, 999) });
    socket.hear({ T: 'b', S: 'AAPL', ...raw('2026-12-18T15:47:00Z', 270.5, 272, 270.2, 271.5, 50) });
    await vi.advanceTimersByTimeAsync(500);
    expect(bars.at(-1)).toEqual({ time: Date.parse('2026-12-18T15:45:00Z'), open: 270, high: 272, low: 269.5, close: 271.5, volume: 1050 });

    // The next bucket opens on the stream's own minute.
    socket.hear({ T: 'b', S: 'AAPL', ...raw('2026-12-18T15:50:00Z', 271.6, 271.8, 271.4, 271.7, 30) });
    await vi.advanceTimersByTimeAsync(500);
    expect(bars.at(-1)).toEqual({ time: Date.parse('2026-12-18T15:50:00Z'), open: 271.6, high: 271.8, low: 271.4, close: 271.7, volume: 30 });

    // No series for a stock Alpaca does not price: nothing comes, rather than a simulated bar.
    await market.followAll([MC]);
    const foreign: Bar[] = [];
    market.onBar('MC', '5m', (bar) => foreign.push(bar));
    socket.hear({ T: 'b', S: 'MC', ...raw('2026-12-18T15:50:00Z', 1, 1, 1, 1, 1) });
    await vi.advanceTimersByTimeAsync(500);
    expect(foreign).toEqual([]);
    market.close();
  });

  // Alpaca's answer for the live candle, one after the other: a refusal, one it cannot read, then the bar of 10:46.
  const REFUSED = () => new Response('too many requests', { status: 429 });
  const GARBLED = () => Response.json({ bars: { AAPL: [{ t: 1 }] } });
  function candleMarket(...failures: (() => Response)[]) {
    vi.useFakeTimers();
    const socket = new FakeSocket();
    const alpaca = fakeAlpaca({ AAPL: 270 }, { AAPL: [raw('2026-12-18T15:46:00Z', 270, 271, 269.5, 270.5, 1000)] });
    let read = 0;
    const fetcher = ((input: URL) => (input.pathname === '/v2/stocks/bars' && ++read <= failures.length ? Promise.resolve(failures[read - 1]!()) : alpaca.fetcher(input))) as typeof fetch;
    const market = marketOn(socket, fetcher);
    const bars: Bar[] = [];
    const trade = async (p: number, t: string) => {
      socket.hear({ T: 't', S: 'AAPL', p, t });
      await vi.advanceTimersByTimeAsync(500);
    };
    return { market, socket, bars, trade, read: () => read, open: () => market.onBar('AAPL', '1m', (bar) => bars.push(bar)) };
  }

  it.each([['refused', REFUSED], ['unreadable', GARBLED]])('reads the live candle again a minute after an answer %s, and it moves', async (_, failure) => {
    const { market, bars, trade, read, open } = candleMarket(failure, failure);
    await market.followAll([AAPL]);
    open();
    await vi.advanceTimersByTimeAsync(0);
    // Twice Alpaca fails, a minute apart; the third answer is good, and nothing more is asked.
    await vi.advanceTimersByTimeAsync(2 * POLL_MS);
    expect(read()).toBe(3);
    await trade(272, '2026-12-18T15:47:10Z');
    expect(bars.at(-1)).toMatchObject({ time: Date.parse('2026-12-18T15:47:00Z'), close: 272 });
    await vi.advanceTimersByTimeAsync(5 * POLL_MS);
    expect(read()).toBe(3);
    market.close();
  });

  it('reads the live candle again when it could not after a cut of the stream', async () => {
    const { market, socket, bars, read, open } = candleMarket(() => Response.json({ bars: { AAPL: [] } }), REFUSED);
    await market.followAll([AAPL]);
    open();
    await vi.advanceTimersByTimeAsync(0);
    // The stream comes back: the minutes missed meanwhile are in Alpaca's bar alone.
    socket.hear({ T: 'success', msg: 'authenticated' });
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(read()).toBe(3);
    expect(bars.at(-1)).toMatchObject({ time: Date.parse('2026-12-18T15:46:00Z'), close: 270.5, volume: 1000 });
    market.close();
  });

  it('never reads the live candle of a stock Alpaca does not price: its ticker is another company’s there', async () => {
    const { market, socket, read } = candleMarket();
    await market.followAll([MC]);
    const foreign: Bar[] = [];
    market.onBar('MC', '1m', (bar) => foreign.push(bar));
    socket.hear({ T: 'success', msg: 'authenticated' });
    await vi.advanceTimersByTimeAsync(3 * POLL_MS);
    expect([read(), foreign]).toEqual([0, []]);
    market.close();
  });

  it('reads the live candle of a chart opened while Alpaca was down, once it prices the stock', async () => {
    vi.useFakeTimers();
    const alpaca = fakeAlpaca({ AAPL: 270 }, { AAPL: [raw('2026-12-18T15:46:00Z', 270, 271, 269.5, 270.5, 1000)] });
    let down = true;
    const market = marketOn(new FakeSocket(), ((input: URL) => (down ? Promise.reject(new TypeError('fetch failed')) : alpaca.fetcher(input))) as typeof fetch);
    await market.followAll([AAPL]);
    const bars: Bar[] = [];
    market.onBar('AAPL', '1m', (bar) => bars.push(bar));
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(bars).toEqual([]);
    down = false;
    // Priced at a minute's poll, read at the next.
    await vi.advanceTimersByTimeAsync(2 * POLL_MS + 500);
    expect(bars.at(-1)).toMatchObject({ time: Date.parse('2026-12-18T15:46:00Z'), close: 270.5 });
    market.close();
  });

  it('asks for no live candle once its chart is closed, whatever the last answer', async () => {
    const { market, read, open } = candleMarket(REFUSED, REFUSED, REFUSED);
    await market.followAll([AAPL]);
    const close = open();
    await vi.advanceTimersByTimeAsync(0);
    close();
    await vi.advanceTimersByTimeAsync(3 * POLL_MS);
    expect(read()).toBe(1);
    market.close();
  });

  it('finds a US ticker typed in any case, a share class too, when Alpaca prices it', async () => {
    const { fetcher } = fakeAlpaca({ 'BRK.B': 480, PLTR: 30 });
    const market = marketOn(new FakeSocket(), fetcher);
    expect(await market.search(' brk.b ', [])).toEqual([{ symbol: 'BRK.B', name: 'BRK.B', currency: 'USD', exchange: 'SMART' }]);
    expect(await market.search('pltr', [])).toMatchObject([{ symbol: 'PLTR' }]);
    expect(await market.search('ZZZZQ', [])).toEqual([]);
    market.close();
  });

  it('puts a moment in its bar: the week on its Monday, a quarter, a half and a year on their first day, New York’s date', () => {
    const day = (at: number) => new Date(at).toISOString().slice(0, 10);
    expect((['1D', '1W', '1M', '3M', '6M', '1Y'] as const).map((period) => day(bucketOf(NOW, period)))).toEqual(['2026-12-18', '2026-12-14', '2026-12-01', '2026-10-01', '2026-07-01', '2026-01-01']);
    // 02:00 UTC on a Monday is still Sunday evening in New York: the week before.
    expect(day(bucketOf(Date.parse('2026-12-14T02:00:00Z'), '1W'))).toBe('2026-12-07');
    expect(new Date(bucketOf(NOW, '4h')).toISOString()).toBe('2026-12-18T13:00:00.000Z');
  });

  it('moves the live bar with each trade, its volume left to the minute’s bar, and stops pricing a stock no longer followed', async () => {
    vi.useFakeTimers();
    const socket = new FakeSocket();
    const { fetcher } = fakeAlpaca({ AAPL: 270, MSFT: 480 });
    const market = marketOn(socket, fetcher);
    await market.followAll([AAPL, MSFT]);
    const bars: Bar[] = [];
    const off = market.onBar('AAPL', '5m', (bar) => bars.push(bar));
    await vi.advanceTimersByTimeAsync(0);
    const trade = async (symbol: string, p: number, t: string) => {
      socket.hear({ T: 't', S: symbol, p, t });
      await vi.advanceTimersByTimeAsync(500);
    };
    // None in the history yet: the bar opens on the first trade.
    const time = Date.parse('2026-12-18T15:45:00Z');
    await trade('AAPL', 271, '2026-12-18T15:47:10Z');
    expect(bars.at(-1)).toEqual({ time, open: 271, high: 271, low: 271, close: 271, volume: 0 });
    await trade('AAPL', 269, '2026-12-18T15:48:00Z');
    await trade('AAPL', 270, '2026-12-18T15:49:00Z');
    expect(bars.at(-1)).toEqual({ time, open: 271, high: 271, low: 269, close: 270, volume: 0 });

    // A message it cannot read is dropped, the stream goes on.
    socket.onmessage!({ data: 'not json' });
    await trade('AAPL', 272, '2026-12-18T15:50:00Z');
    expect(bars.at(-1)).toMatchObject({ time: time + 5 * 60_000, open: 272 });

    const pushed = bars.length;
    off();
    await trade('AAPL', 273, '2026-12-18T15:51:00Z');
    expect(bars).toHaveLength(pushed);

    market.unfollow('AAPL');
    expect(market.instruments().map((i) => i.symbol)).toEqual(['MSFT']);
    expect(subscriptions(socket).at(-1)).toBe('unsubscribe AAPL');
    await trade('AAPL', 300, '2026-12-18T15:52:00Z');
    expect(market.quote('AAPL')?.last).toBe(273);
    market.close();
  });

  it('ranks the US stocks from Alpaca’s screener, a followed one on its own exchange, and says a call it refuses', async () => {
    const { fetcher } = fakeAlpaca({ AAPL: 270 });
    const asked: string[] = [];
    let refused = false;
    const screener = (async (input: URL) => {
      if (refused) return new Response('too many requests', { status: 429 });
      if (!input.pathname.startsWith('/v1beta1/screener/')) return fetcher(input);
      asked.push(`${input.pathname.split('/').at(-1)} ${input.searchParams.get('by') ?? ''}`.trim());
      const rows = (...symbols: string[]) => symbols.map((symbol) => ({ symbol }));
      return Response.json(input.pathname.endsWith('movers') ? { gainers: rows('NVDA', 'AAPL'), losers: rows('TSLA') } : { most_actives: rows('AAPL', 'F') });
    }) as unknown as typeof fetch;
    const market = marketOn(new FakeSocket(), screener);
    await market.followAll([AAPL]);
    const ranked = async (code: ScanCode) => (await market.scan(code, 'US')).map((row) => `${row.rank} ${row.symbol} ${row.exchange}`);
    expect(await ranked('TOP_PERC_GAIN')).toEqual(['1 NVDA SMART', '2 AAPL NASDAQ']);
    expect(await ranked('TOP_PERC_LOSE')).toEqual(['1 TSLA SMART']);
    expect(await ranked('MOST_ACTIVE')).toEqual(['1 AAPL NASDAQ', '2 F SMART']);
    expect(await ranked('HOT_BY_VOLUME')).toEqual(['1 AAPL NASDAQ', '2 F SMART']);
    expect(asked).toEqual(['movers', 'movers', 'most-actives volume', 'most-actives trades']);
    // Alpaca prices the US alone: nothing asked for another market.
    expect(await market.scan('MOST_ACTIVE', 'PARIS')).toEqual([]);
    expect(asked).toHaveLength(4);

    refused = true;
    await expect(market.scan('MOST_ACTIVE', 'US')).rejects.toThrow(/429: too many requests/);
    await expect(market.search('PLTR', [])).rejects.toThrow(/429/);
    // Two weeks are made of Alpaca's weeks: its refusal is said there too.
    await expect(market.bars('AAPL', '2W')).rejects.toThrow(/429/);
    market.close();
  });

  it('says its prices could not be read again, and takes it back at the next minute that answers', async () => {
    vi.useFakeTimers();
    const { fetcher } = fakeAlpaca({ AAPL: 270, MSFT: 480 });
    let down = false;
    const market = marketOn(new FakeSocket(), (async (input: URL) => (down ? new Response('down', { status: 503 }) : fetcher(input))) as unknown as typeof fetch, 1);
    await market.followAll([AAPL, MSFT]);
    let told = 0;
    const off = market.onState(() => told++);
    down = true;
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect([market.state().problem, told]).toEqual([expect.stringMatching(/503: down/), 1]);
    // The last price read stays, never replaced by an invented one.
    expect(market.quote('MSFT')).toMatchObject({ last: 480 });
    down = false;
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect([market.state().problem, told]).toEqual([null, 2]);
    off();
    market.close();
  });

  it('reads a stock’s daily bars split-adjusted from the SIP, page after page, at New York’s date, closed at the closing auction', async () => {
    // A 4-for-1 split since: the raw prices are four times the adjusted ones. On the 2nd a late print of 100 shares at
    // 158 made Alpaca's close; the auction crossed a million at 150. The 3rd had no auction: its close stays.
    const answers: Record<string, unknown[]> = {
      split: [
        { bars: { AAPL: [raw('2019-01-02T05:00:00Z', 38.7, 39.7, 38.6, 39.5, 148e6)] }, next_page_token: 'p2' },
        { bars: { AAPL: [raw('2019-01-03T05:00:00Z', 35.9, 36.4, 35.5, 35.5, 365e6)] }, next_page_token: null },
      ],
      raw: [{ bars: { AAPL: [raw('2019-01-02T05:00:00Z', 154.8, 158.8, 154.4, 158, 37e6), raw('2019-01-03T05:00:00Z', 143.6, 145.6, 142, 142, 91e6)] }, next_page_token: null }],
      auctions: [{ auctions: { AAPL: [{ d: '2019-01-02', c: [{ p: 150, s: 1e6 }, { p: 158, s: 100 }], o: [] }] }, next_page_token: null }],
    };
    const asked: URL[] = [];
    const fetcher = (async (input: URL) => {
      asked.push(input);
      const kind = input.pathname.endsWith('/auctions') ? 'auctions' : input.searchParams.get('adjustment')!;
      return Response.json(answers[kind]!.shift());
    }) as unknown as typeof fetch;
    const bars = await alpacaDailyBars({ key: 'k', secret: 's' }, 'AAPL', Date.UTC(2019, 0, 1), Date.UTC(2019, 0, 4), fetcher);
    expect(bars).toEqual([
      { time: Date.UTC(2019, 0, 2), open: 38.7, high: 39.7, low: 37.5, close: 37.5, volume: 148e6 },
      { time: Date.UTC(2019, 0, 3), open: 35.9, high: 36.4, low: 35.5, close: 35.5, volume: 365e6 },
    ]);
    expect(asked.map((url) => [url.pathname, url.searchParams.get('adjustment'), url.searchParams.get('feed'), url.searchParams.get('page_token')])).toEqual([
      ['/v2/stocks/bars', 'split', 'sip', null],
      ['/v2/stocks/bars', 'split', 'sip', 'p2'],
      ['/v2/stocks/bars', 'raw', 'sip', null],
      ['/v2/stocks/auctions', null, 'sip', null],
    ]);
  });
});

// The Simulation on real prices: the simulated broker's book and fills, on Alpaca's prices.
describe('Simulation on real prices', () => {
  afterEach(() => vi.useRealTimers());

  it('opens on the trader’s lists, prices the US stocks, leaves the others unpriced, and fills orders on the real prices', async () => {
    vi.useFakeTimers();
    const socket = new FakeSocket();
    const { fetcher } = fakeAlpaca({ AAPL: 270, MSFT: 480 });
    const market = marketOn(socket, fetcher);
    // The lists shared with Paper and Live: two US stocks and a Paris one.
    await market.followAll([AAPL, MSFT, MC]);
    const gateway = new SimulatedBroker({ market, now });
    expect(gateway.instruments().map((i) => [i.symbol, i.quotes])).toEqual([
      ['AAPL', 'alpaca'],
      ['MSFT', 'alpaca'],
      ['MC', 'unavailable'],
    ]);
    expect(gateway.quote('AAPL')).toMatchObject({ last: 270 });
    // The desk's quote feed, opened after the lists were read, gets their last prices at once.
    const told: string[] = [];
    gateway.onQuote((quote) => told.push(`${quote.symbol} ${quote.last}`));
    expect(told).toEqual(['AAPL 270', 'MSFT 480']);
    expect(gateway.account()).toMatchObject({ simulated: true, baseCurrency: 'USD', nav: SIM_CASH_USD, positions: [], feed: { source: 'alpaca', state: 'live' } });
    await expect(gateway.placeSingle({ ref: 'mc', symbol: 'MC', action: 'BUY', qty: 1, orderType: 'MKT', price: null })).rejects.toThrow(/No price/);

    // A limit under the market waits; the real price coming through it fills it at that price, IBKR's commission on it.
    await gateway.placeSingle({ ref: 'buy', symbol: 'AAPL', action: 'BUY', qty: 10, orderType: 'LMT', price: 268 });
    expect(await gateway.executions()).toEqual([]);
    socket.hear({ T: 't', S: 'AAPL', p: 267.9, t: '2026-12-18T15:45:02Z' });
    await vi.advanceTimersByTimeAsync(500);
    const [fill] = await gateway.executions();
    expect(fill).toMatchObject({ symbol: 'AAPL', side: 'BUY', qty: 10, price: 267.9, currency: 'USD', fxToBase: 1, commission: 1 });
    expect(gateway.account().positions).toMatchObject([{ symbol: 'AAPL', qty: 10, avgCost: 267.9 }]);
    expect(gateway.account().balances!.cash).toBeCloseTo(SIM_CASH_USD - 2679 - 1, 6);
    market.close();

    // Opened again on its journal: the same position and cash, rebuilt from the fills.
    const again = marketOn(new FakeSocket(), fetcher);
    await again.followAll([AAPL]);
    const reopened = new SimulatedBroker({ market: again, now, journal: [fill as BrokerExecution] });
    expect(reopened.account().positions).toMatchObject([{ symbol: 'AAPL', qty: 10, avgCost: 267.9 }]);
    expect(reopened.account().balances!.cash).toBeCloseTo(SIM_CASH_USD - 2680, 6);
    again.close();
  });

  it('keeps an order out of its session waiting, as a broker queues it, and fills it on the first price of its session', async () => {
    vi.useFakeTimers();
    const socket = new FakeSocket();
    const { fetcher } = fakeAlpaca({ AAPL: 270 });
    const market = marketOn(socket, fetcher);
    await market.followAll([AAPL]);
    const gateway = new SimulatedBroker({ market, now });
    const trade = async (p: number, t: string) => {
      socket.hear({ T: 't', S: 'AAPL', p, t });
      await vi.advanceTimersByTimeAsync(500);
    };
    const fills = async () => (await gateway.executions()).map((e) => `${e.side} ${e.qty} @${e.price}`);
    // Friday after the close: a market order and a limit kept to the session wait; a limit allowing the extended hours fills.
    await trade(270, '2026-12-18T21:30:00Z');
    await gateway.placeSingle({ ref: 'mkt', symbol: 'AAPL', action: 'BUY', qty: 10, orderType: 'MKT', price: null });
    await gateway.placeSingle({ ref: 'lmt', symbol: 'AAPL', action: 'BUY', qty: 5, orderType: 'LMT', price: 275 });
    await gateway.placeSingle({ ref: 'ext', symbol: 'AAPL', action: 'BUY', qty: 1, orderType: 'LMT', price: 275, outsideRth: true });
    expect(await fills()).toEqual(['BUY 1 @270']);
    // Monday before the open: still waiting. The first trade of the session fills both, at its price.
    await trade(272, '2026-12-21T13:00:00Z');
    expect(await fills()).toEqual(['BUY 1 @270']);
    await trade(273, '2026-12-21T14:30:05Z');
    expect(await fills()).toEqual(['BUY 1 @270', 'BUY 10 @273', 'BUY 5 @273']);
    // A stop gone through after the close triggers in the next session only, on its price.
    await gateway.placeSingle({ ref: 'stp', symbol: 'AAPL', action: 'SELL', qty: 16, orderType: 'STP', price: 265 });
    await trade(260, '2026-12-21T21:30:00Z');
    expect(await fills()).toHaveLength(3);
    await trade(264, '2026-12-22T14:31:00Z');
    expect((await fills()).at(-1)).toBe('SELL 16 @264');
    // Closing a position out of the session waits for the open as well.
    await gateway.placeSingle({ ref: 'again', symbol: 'AAPL', action: 'BUY', qty: 2, orderType: 'MKT', price: null });
    await trade(266, '2026-12-22T21:10:00Z');
    expect(gateway.account().positions).toMatchObject([{ symbol: 'AAPL', qty: 2 }]);
    await gateway.closePosition('AAPL');
    expect(gateway.account().positions).toMatchObject([{ symbol: 'AAPL', qty: 2 }]);
    await trade(268, '2026-12-23T14:30:01Z');
    expect(gateway.account().positions).toEqual([]);
    market.close();
  });

  it('prices and fills on the last sales alone: odd lots, prints out of sequence or at an average price move nothing; a Form T trade is the extended hours’', async () => {
    vi.useFakeTimers();
    const socket = new FakeSocket();
    const { fetcher } = fakeAlpaca({ AAPL: 270 });
    const market = marketOn(socket, fetcher);
    await market.followAll([AAPL]);
    const gateway = new SimulatedBroker({ market, now });
    const trade = async (p: number, t: string, c: string[], z = 'C') => {
      socket.hear({ T: 't', S: 'AAPL', p, t, c, z });
      await vi.advanceTimersByTimeAsync(500);
    };
    const fills = async () => (await gateway.executions()).map((e) => `${e.side} ${e.qty} @${e.price}`);
    await gateway.placeSingle({ ref: 'stp', symbol: 'AAPL', action: 'BUY', qty: 10, orderType: 'STP', price: 275 });
    // In the session, Friday: an odd lot, a trade sold out of sequence, one derivatively priced at an average price, an
    // average price on NYSE's tape, and a Form T trade reported late.
    await trade(280, '2026-12-18T15:45:01Z', ['@', 'I']);
    await trade(281, '2026-12-18T15:45:02Z', ['@', 'Z']);
    await trade(282, '2026-12-18T15:45:03Z', ['@', '4', 'W']);
    await trade(283, '2026-12-18T15:45:04Z', [' ', 'B'], 'A');
    await trade(284, '2026-12-18T15:45:05Z', ['@', 'T']);
    expect(await fills()).toEqual([]);
    expect(gateway.quote('AAPL')).toMatchObject({ last: 270, session: 'regular' });
    // After the close, a Form T trade: the after-hours' price, which a limit allowing them fills on, not the stop.
    await trade(276, '2026-12-18T21:30:00Z', ['@', 'T']);
    expect(gateway.quote('AAPL')).toMatchObject({ last: 276, session: 'post' });
    await gateway.placeSingle({ ref: 'ext', symbol: 'AAPL', action: 'BUY', qty: 1, orderType: 'LMT', price: 277, outsideRth: true });
    expect(await fills()).toEqual(['BUY 1 @276']);
    // A bunched trade on Nasdaq's tape is a last sale: Monday's open fills the stop on it.
    await trade(275.5, '2026-12-21T14:30:05Z', ['@', 'B']);
    expect(await fills()).toEqual(['BUY 1 @276', 'BUY 10 @275.5']);
    market.close();
  });

  it('gives Hermes the next US sessions: an early close named, holidays and weekends skipped, in the desk’s zone', () => {
    const zone = deskTimeZone;
    setDeskTimeZone('Europe/Paris');
    try {
      // Christmas Eve, 12:30 in Paris: today still to come, then Monday.
      expect(usMarket(Date.parse('2026-12-24T11:30:00Z'))).toMatchObject({
        now: 'Thursday 2026-12-24 12:30',
        open: false,
        sessions: ['Thursday 2026-12-24 15:30 to 19:00 (early close)', 'Monday 2026-12-28 15:30 to 22:00', 'Tuesday 2026-12-29 15:30 to 22:00', 'Wednesday 2026-12-30 15:30 to 22:00'],
      });
      expect(usMarket(Date.parse('2026-12-24T17:00:00Z')).open).toBe(true);
      // Past the early close: closed, and the next one is Monday's.
      expect(usMarket(Date.parse('2026-12-24T18:30:00Z'))).toMatchObject({ open: false, sessions: expect.not.arrayContaining(['Thursday 2026-12-24 15:30 to 19:00 (early close)']) });
      // The clocks change in New York three weeks before Paris: the bell rings at 14:30 there.
      expect(usMarket(Date.parse('2027-03-14T12:00:00Z')).sessions[0]).toBe('Monday 2027-03-15 14:30 to 21:00');
    } finally {
      setDeskTimeZone(zone);
    }
  });

  it('closes at 13:00 on an early close and not at all on a holiday: an order sent then waits for the next session', async () => {
    vi.useFakeTimers();
    const socket = new FakeSocket();
    const { fetcher } = fakeAlpaca({ AAPL: 270 });
    const market = marketOn(socket, fetcher);
    await market.followAll([AAPL]);
    const gateway = new SimulatedBroker({ market, now });
    const trade = async (p: number, t: string, c: string[] = ['@']) => {
      socket.hear({ T: 't', S: 'AAPL', p, t, c, z: 'C' });
      await vi.advanceTimersByTimeAsync(500);
    };
    expect(sessionOf(Date.parse('2026-12-23T18:30:00Z'))).toBe('regular');
    // Christmas Eve, 13:30 in New York: after the early close.
    expect(sessionOf(Date.parse('2026-12-24T18:30:00Z'))).toBe('post');
    await trade(271, '2026-12-24T18:30:00Z', ['@', 'T']);
    expect(gateway.quote('AAPL')).toMatchObject({ last: 271, session: 'post' });
    await gateway.placeSingle({ ref: 'mkt', symbol: 'AAPL', action: 'BUY', qty: 3, orderType: 'MKT', price: null });
    await trade(272, '2026-12-24T18:45:00Z');
    // Christmas: no session all day, morning included.
    expect(sessionOf(Date.parse('2026-12-25T13:00:00Z'))).toBe('post');
    expect(sessionOf(Date.parse('2026-12-25T15:00:00Z'))).toBe('post');
    await trade(273, '2026-12-25T15:00:00Z');
    expect(await gateway.executions()).toEqual([]);
    await trade(274, '2026-12-28T14:30:02Z');
    expect((await gateway.executions()).map((e) => `${e.qty} @${e.price}`)).toEqual(['3 @274']);
    market.close();
  });

  it('keeps its working orders across a restart, and follows the stocks it holds or has an order on, listed or not', async () => {
    vi.useFakeTimers();
    const { fetcher } = fakeAlpaca({ AAPL: 270, NVDA: 140 });
    let kept: SimBook | null = null;
    const book = { read: () => kept && structuredClone(kept), write: (next: SimBook) => void (kept = structuredClone(next)) };
    const socket = new FakeSocket();
    const market = marketOn(socket, fetcher);
    await market.followAll([AAPL, NVDA]);
    const bought = { execId: 'e1', permId: 1, orderRef: 'entry', symbol: 'AAPL', currency: 'USD', side: 'BUY', qty: 10, price: 268, executedAt: NOW, fxToBase: 1, commission: 1 } as BrokerExecution;
    const gateway = new SimulatedBroker({ market, now, journal: [bought], book });
    await gateway.placeSingle({ ref: 'stop', symbol: 'AAPL', action: 'SELL', qty: 10, orderType: 'STP', price: 265 });
    await gateway.placeSingle({ ref: 'nvda', symbol: 'NVDA', action: 'BUY', qty: 1, orderType: 'LMT', price: 100 });
    market.close();

    // The engine restarted, both taken off the lists since: the position from the journal, the orders from the book.
    const after = new FakeSocket();
    const again = marketOn(after, fetcher);
    const reopened = new SimulatedBroker({ market: again, now, journal: [bought], book });
    expect(reopened.account().orders.map((o) => [o.symbol, o.orderType, o.price])).toEqual([['AAPL', 'STP', 265], ['NVDA', 'LMT', 100]]);
    await vi.waitFor(() => expect(reopened.account().positions).toMatchObject([{ symbol: 'AAPL', qty: 10, marketPrice: 270 }]));
    expect(reopened.instruments().map((i) => [i.symbol, i.quotes])).toEqual([['AAPL', 'alpaca'], ['NVDA', 'alpaca']]);
    expect(reopened.account().nav).toBeCloseTo(SIM_CASH_USD - 2681 + 2700, 6);
    after.hear({ T: 't', S: 'AAPL', p: 264, t: '2026-12-18T15:50:00Z', c: ['@'], z: 'C' });
    await vi.advanceTimersByTimeAsync(500);
    expect(await reopened.executions()).toMatchObject([{ side: 'BUY' }, { side: 'SELL', qty: 10, price: 264, orderRef: 'stop' }]);
    expect(kept!.orders.map((o) => o.symbol)).toEqual(['NVDA']);
    again.close();
  });

  it('opens with Alpaca down or refusing its keys: the stocks unavailable, the problem told, then priced once it answers', async () => {
    vi.useFakeTimers();
    for (const failure of ['network', 401] as const) {
      const { fetcher: answering } = fakeAlpaca({ AAPL: 270 });
      let down = true;
      const fetcher = (async (input: URL) => {
        if (!down) return answering(input);
        if (failure === 'network') throw new TypeError('fetch failed');
        return new Response('{"message":"forbidden"}', { status: 401 });
      }) as unknown as typeof fetch;
      const socket = new FakeSocket();
      const market = marketOn(socket, fetcher);
      await market.followAll([AAPL, MC]);
      const gateway = new SimulatedBroker({ market, now });
      expect(gateway.instruments().map((i) => [i.symbol, i.quotes])).toEqual([['AAPL', 'unavailable'], ['MC', 'unavailable']]);
      expect(gateway.account().feed!.problem).toMatch(failure === 'network' ? /fetch failed/ : /401/);
      await vi.advanceTimersByTimeAsync(POLL_MS);
      expect(gateway.instruments()[0]!.quotes).toBe('unavailable');
      down = false;
      await vi.advanceTimersByTimeAsync(POLL_MS);
      expect(gateway.instruments().map((i) => [i.symbol, i.quotes])).toEqual([['AAPL', 'alpaca'], ['MC', 'unavailable']]);
      expect(gateway.quote('AAPL')).toMatchObject({ last: 270 });
      expect(gateway.account().feed!.problem).toBeNull();
      market.close();
    }
  });

  it('turns a stop limit gone through on a gap into its limit, which waits instead of filling past it', async () => {
    vi.useFakeTimers();
    const socket = new FakeSocket();
    const { fetcher } = fakeAlpaca({ AAPL: 270 });
    const market = marketOn(socket, fetcher);
    await market.followAll([AAPL]);
    const gateway = new SimulatedBroker({ market, now });
    const trade = async (p: number, t: string) => {
      socket.hear({ T: 't', S: 'AAPL', p, t, c: ['@'], z: 'C' });
      await vi.advanceTimersByTimeAsync(500);
    };
    await gateway.placeSingle({ ref: 'sl', symbol: 'AAPL', action: 'BUY', qty: 4, orderType: 'STPLMT', price: 275, limitPrice: 276 });
    await trade(280, '2026-12-18T15:46:00Z');
    expect(await gateway.executions()).toEqual([]);
    expect(gateway.account().orders).toMatchObject([{ orderType: 'LMT', price: 276 }]);
    // Back under the stop: the limit it became fills.
    await trade(273, '2026-12-18T15:47:00Z');
    expect((await gateway.executions()).map((e) => `${e.qty} @${e.price}`)).toEqual(['4 @273']);
    market.close();
  });
});
