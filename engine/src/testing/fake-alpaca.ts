import websocket from '@fastify/websocket';
import Fastify from 'fastify';
import type { AddressInfo } from 'node:net';
import { LAB_UNIVERSE } from '../../../shared/lab-universe.ts';
import type { Bar, Preset, WatchItem } from '../../../shared/schemas.ts';
import { MINUTE_MS, zonedTime } from '../../../shared/time.ts';
import { createAlpacaMarket } from '../broker/alpaca-market.ts';
import type { BrokerExecution } from '../broker/gateway.ts';
import { SimulatedBroker } from '../broker/simulated-broker.ts';
import type { UsIsins } from '../fundamentals/us-isins.ts';
import { generatedBars, priceOf, quoteWalk, US_SYMBOLS } from './generated-market.ts';

// Alpaca's market data as the desk reads it, for the tests and the showcase: its REST (snapshots, bars, auctions, the
// screener, an empty news page) and its delayed SIP stream, on the tests' generated market (generated-market.ts). Never
// Alpaca's own data, whose terms forbid passing it on. In memory (`fakeAlpacaMarket`: a fetcher and a socket for
// createAlpacaMarket) or on a port of this machine (`startFakeAlpaca`, which a spawned engine reaches through
// ALPACA_MARKET_URL, with any keys).

// The plan's delay: the stream's trades and the snapshots' last ones are 15 minutes old, as Alpaca's.
const DELAY_MS = 15 * MINUTE_MS;
const PERIOD: Record<string, Preset> = { '1Min': '1m', '2Min': '2m', '3Min': '3m', '5Min': '5m', '10Min': '10m', '15Min': '15m', '30Min': '30m', '1Hour': '1h', '2Hour': '2h', '3Hour': '3h', '4Hour': '4h', '1Day': '1D', '1Week': '1W', '1Month': '1M', '3Month': '3M', '6Month': '6M', '12Month': '1Y' };
const INTRADAY = new Set<Preset>(['1m', '2m', '3m', '5m', '10m', '15m', '30m', '1h', '2h', '3h', '4h']);
// The plain US tickers it prices, whichever are asked, share classes included (BRK.B).
const priced = (symbol: string) => /^[A-Z]{1,5}(\.[A-Z])?$/.test(symbol);

// A bar as Alpaca sends it: a day's, a week's or a month's stamped at New York's midnight of its date.
const raw = (bar: Bar, period: Preset) => {
  const day = new Date(bar.time);
  const at = INTRADAY.has(period) ? bar.time : zonedTime('America/New_York', day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate());
  return { t: new Date(at).toISOString(), o: bar.open, h: bar.high, l: bar.low, c: bar.close, v: bar.volume };
};

type Options = { now?: () => number };
type Answer = { status: number; body: unknown };

// The REST side: what Alpaca answers a GET of `url`. Each symbol's bars of a period are drawn once, at the first ask,
// and every page reads them: the same bar for the same moment. They end where the plan's delay does, on the last trade's
// price: drawn up to now, their last quarter of an hour never shows and the price has left the chart's.
function restOf(now: () => number, lastOf: (symbol: string) => number) {
  const drawn = new Map<string, Bar[]>();
  const series = (symbol: string, period: Preset) => {
    const key = `${symbol}|${period}`;
    if (!drawn.has(key)) drawn.set(key, generatedBars(symbol, period, now() - DELAY_MS));
    return drawn.get(key)!;
  };
  const listOf = (url: URL) => (url.searchParams.get('symbols') ?? '').split(',').filter(priced);
  // Today's change of a stock, for the screener.
  const change = (symbol: string) => {
    const [before, today] = series(symbol, '1D').slice(-2);
    return before && today ? today.close / before.close - 1 : 0;
  };
  return (url: URL): Answer => {
    const q = url.searchParams;
    switch (url.pathname) {
      case '/v2/stocks/snapshots': {
        const at = new Date(now() - DELAY_MS).toISOString();
        return {
          status: 200,
          body: Object.fromEntries(listOf(url).map((symbol) => {
            const [yesterday, today] = series(symbol, '1D').slice(-2).map((bar) => raw(bar, '1D'));
            return [symbol, { latestTrade: { p: lastOf(symbol), t: at, c: ['@'], z: 'C' }, dailyBar: today, prevDailyBar: yesterday }];
          })),
        };
      }
      case '/v2/stocks/bars': {
        const period = PERIOD[q.get('timeframe') ?? '1Day'];
        if (period === undefined) return { status: 422, body: { message: 'invalid timeframe' } };
        const from = Date.parse(q.get('start') ?? '1970-01-01');
        const until = Math.min(q.get('end') ? Date.parse(q.get('end')!) : now(), now() - DELAY_MS);
        const limit = Number(q.get('limit') ?? '1000');
        const bars = Object.fromEntries(listOf(url).map((symbol) => {
          const within = series(symbol, period).filter((bar) => bar.time >= from && bar.time <= until).map((bar) => raw(bar, period));
          return [symbol, q.get('sort') === 'desc' ? within.reverse().slice(0, limit) : within.slice(0, limit)];
        }));
        return { status: 200, body: { bars, next_page_token: null } };
      }
      // The closing auctions: none, each daily bar's close stands as the official one.
      case '/v2/stocks/auctions':
        return { status: 200, body: { auctions: {}, next_page_token: null } };
      case '/v1beta1/screener/stocks/movers': {
        const ranked = [...US_SYMBOLS].sort((a, b) => change(b) - change(a));
        return { status: 200, body: { gainers: ranked.filter((s) => change(s) > 0).map((symbol) => ({ symbol })), losers: ranked.filter((s) => change(s) < 0).reverse().map((symbol) => ({ symbol })) } };
      }
      case '/v1beta1/screener/stocks/most-actives': {
        const volume = (symbol: string) => series(symbol, '1D').at(-1)?.volume ?? 0;
        return { status: 200, body: { most_actives: [...US_SYMBOLS].sort((a, b) => volume(b) - volume(a)).map((symbol) => ({ symbol })) } };
      }
      case '/v1beta1/news':
        return { status: 200, body: { news: [], next_page_token: null } };
      default:
        return { status: 404, body: { message: 'not found' } };
    }
  };
}

// The stream side, one connection: the handshake, the subscriptions (trades, or the news, which stay quiet), and the
// trades it is handed for the symbols subscribed. `send` writes one frame.
function streamOf(send: (frame: string) => void) {
  const held = new Set<string>();
  const out = (...messages: unknown[]) => send(JSON.stringify(messages));
  out({ T: 'success', msg: 'connected' });
  return {
    held,
    receive(data: string) {
      const message = JSON.parse(data) as { action: string; trades?: string[]; news?: string[] };
      if (message.action === 'auth') return out({ T: 'success', msg: 'authenticated' });
      if (message.news) return out({ T: 'subscription', news: message.news });
      for (const symbol of message.trades ?? []) {
        if (message.action === 'subscribe') held.add(symbol);
        else held.delete(symbol);
      }
      out({ T: 'subscription', trades: [...held], bars: [...held] });
    },
    trades(prints: { symbol: string; price: number; at: number }[]) {
      const shown = prints.filter((print) => held.has(print.symbol));
      if (shown.length > 0) out(...shown.map(({ symbol, price, at }) => ({ T: 't', S: symbol, p: price, t: new Date(at).toISOString(), c: ['@'], z: 'C' })));
    },
  };
}

// The market's last prices: each symbol's generated one until a trade moves it.
function lastPrices() {
  const last = new Map<string, number>();
  return { last, lastOf: (symbol: string) => last.get(symbol) ?? priceOf(symbol) };
}

// In memory, for a test's createAlpacaMarket or createNewsFeed: their `fetcher` and `connect`, and `trade` to print a
// trade (15 minutes old by default, as the plan's) on every socket open. tradeEveryMs: each stock subscribed prints a
// small step from its last price that often, as the port's server does; none by default.
function fakeAlpacaMarket({ now = Date.now, tradeEveryMs = 0 }: Options & { tradeEveryMs?: number } = {}) {
  const { last, lastOf } = lastPrices();
  const rest = restOf(now, lastOf);
  const streams = new Set<ReturnType<typeof streamOf>>();
  const walk = quoteWalk();
  if (tradeEveryMs > 0) {
    setInterval(() => {
      const at = now() - DELAY_MS;
      for (const symbol of new Set([...streams].flatMap((stream) => [...stream.held]))) {
        const price = walk.step(symbol, lastOf(symbol), tradeEveryMs);
        last.set(symbol, price);
        for (const stream of streams) stream.trades([{ symbol, price, at }]);
      }
    }, tradeEveryMs).unref();
  }
  const fetcher = (async (input: URL | string) => {
    const { status, body } = rest(new URL(input));
    return Response.json(body, { status });
  }) as unknown as typeof fetch;
  const connect = () => {
    let stream: ReturnType<typeof streamOf> | null = null;
    const socket = {
      onmessage: null as ((event: { data: string }) => void) | null,
      onclose: null as (() => void) | null,
      // Delivered later, as over a network: the handshake's answers come once the frame that asked has returned.
      send: (data: string) => queueMicrotask(() => stream?.receive(data)),
      close: () => {
        if (stream) streams.delete(stream);
        stream = null;
        socket.onclose?.();
      },
    };
    // The handshake once the caller has set its handlers, as a socket opens after it is made.
    queueMicrotask(() => {
      stream = streamOf((frame) => socket.onmessage?.({ data: frame }));
      streams.add(stream);
    });
    return socket as unknown as WebSocket;
  };
  return {
    fetcher,
    connect,
    trade(symbol: string, price: number, at = now() - DELAY_MS) {
      last.set(symbol, price);
      for (const stream of streams) stream.trades([{ symbol, price, at }]);
    },
  };
}

// The Simulation as the engine opens it, on the fake Alpaca in memory: the trader's `follow` read first, its `journal`
// of fills giving its positions and cash, the stocks named as the engine names them. `alpaca.trade` moves a price.
export async function fakeSimulation({ now = Date.now, follow = [], journal = [], tradeEveryMs = 0, isins }: Options & { follow?: WatchItem[]; journal?: BrokerExecution[]; tradeEveryMs?: number; isins?: UsIsins } = {}) {
  const alpaca = fakeAlpacaMarket({ now, tradeEveryMs });
  const nameOf = (symbol: string) => LAB_UNIVERSE.find((item) => item.symbol === symbol)?.name ?? null;
  const market = createAlpacaMarket({ key: 'key', secret: 'secret', now, log: () => undefined, fetcher: alpaca.fetcher, connect: alpaca.connect, nameOf });
  await market.followAll(follow);
  return { broker: new SimulatedBroker({ market, now, journal, ...(isins ? { isins } : {}) }), alpaca };
}

export type FakeAlpaca = { url: string; close: () => Promise<void> };

// On a port of this machine. tradeEveryMs: how often each stock subscribed prints a trade, a small step from its last
// price.
export async function startFakeAlpaca({ now = Date.now, tradeEveryMs = 1000 }: Options & { tradeEveryMs?: number } = {}): Promise<FakeAlpaca> {
  const { last, lastOf } = lastPrices();
  const rest = restOf(now, lastOf);
  const walk = quoteWalk();
  const app = Fastify();
  await app.register(websocket);
  const answer = (url: string) => rest(new URL(url, 'http://alpaca'));
  const stream = (socket: { send: (frame: string) => void; on: (event: 'message', listener: (data: Buffer) => void) => void }) => {
    const one = streamOf((frame) => socket.send(frame));
    socket.on('message', (data) => one.receive(String(data)));
    return one;
  };
  app.get('/*', async (request, reply) => {
    const { status, body } = answer(request.url);
    return reply.code(status).send(body);
  });
  // The news: a page and a stream on the same path.
  app.route({ method: 'GET', url: '/v1beta1/news', handler: async (request) => answer(request.url).body, wsHandler: (socket) => void stream(socket) });
  app.get('/v2/delayed_sip', { websocket: true }, (socket) => {
    const one = stream(socket);
    const timer = setInterval(() => {
      const at = now() - DELAY_MS;
      one.trades([...one.held].map((symbol) => {
        const price = walk.step(symbol, lastOf(symbol), tradeEveryMs);
        last.set(symbol, price);
        return { symbol, price, at };
      }));
    }, tradeEveryMs);
    socket.on('close', () => clearInterval(timer));
  });

  await app.listen({ host: '127.0.0.1', port: 0 });
  return { url: `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`, close: () => app.close() };
}
