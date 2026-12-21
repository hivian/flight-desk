import websocket from '@fastify/websocket';
import Fastify from 'fastify';
import type { AddressInfo } from 'node:net';
import { DAY_MS, MINUTE_MS, zonedParts } from '../../../shared/time.ts';
import { sessionOf } from '../broker/alpaca-market.ts';

// Alpaca's market data as the desk reads it, served from this machine for the tests and the showcase: its REST
// (snapshots, bars) and its delayed SIP stream, on prices generated here; its news, empty. Never Alpaca's own data, whose terms forbid
// passing it on. The engine reaches it through ALPACA_MARKET_URL, with any keys.

// The plan's delay: the stream's trades and the snapshots' last ones are 15 minutes old, as Alpaca's.
const DELAY_MS = 15 * MINUTE_MS;
const DAILY_VOL = 0.015;
const OPEN_MINUTE = 9 * 60 + 30;
// A day's bar stamped as Alpaca stamps it: New York's midnight, in UTC.
const NY_MIDNIGHT_UTC_HOUR = 5;
// Each symbol's last price, roughly where the stock trades: the walk ends there.
const PRICES: Record<string, number> = { AAPL: 187.4, MSFT: 415.8, NVDA: 118.2, AMZN: 184.9, META: 521.3, GOOGL: 172.6, TSLA: 244.6, SPY: 602.4, QQQ: 521.7 };

function hash(text: string): number {
  let h = 2_166_136_261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16_777_619);
  return h >>> 0;
}
// A number in [0, 1) from a seed, the same for the same seed.
const noise = (seed: string) => hash(seed) / 4_294_967_296;
const round = (price: number) => Math.round(price * 100) / 100;
// The plain US tickers it prices, whichever are asked, share classes included (BRK.B).
const priced = (symbol: string) => /^[A-Z]{1,5}(\.[A-Z])?$/.test(symbol);
const basePrice = (symbol: string) => PRICES[symbol] ?? round(40 + noise(symbol) * 360);

// The bar of a symbol at a step, from a walk that ends on its base price at the newest step.
function barAt(symbol: string, index: number, stepMs: number, close: number) {
  const sigma = DAILY_VOL * Math.sqrt(stepMs / DAY_MS);
  const open = round(close * (1 + (noise(`${symbol}:${index}:o`) - 0.5) * 2 * sigma));
  const high = round(Math.max(open, close) * (1 + noise(`${symbol}:${index}:h`) * sigma));
  const low = round(Math.min(open, close) * (1 - noise(`${symbol}:${index}:l`) * sigma));
  return { o: open, h: high, l: low, c: close, v: Math.round(1_000 + noise(`${symbol}:${index}:v`) * 50_000 * (stepMs / MINUTE_MS) ** 0.5) };
}

const STEP_MINUTES: Record<string, number> = { '1Min': 1, '2Min': 2, '3Min': 3, '5Min': 5, '10Min': 10, '15Min': 15, '30Min': 30, '1Hour': 60, '2Hour': 120, '3Hour': 180, '4Hour': 240 };
// Whether a moment is a trading day's: a weekday the NYSE opens (its holidays are after-hours all day), read at noon
// in New York, in the session whatever the season.
const NOON_UTC_HOUR = 17;
const tradingDay = (at: number) => sessionOf(Date.UTC(...ymd(at), NOON_UTC_HOUR)) === 'regular';
const ymd = (at: number): [number, number, number] => {
  const { year, month, day } = zonedParts(at, 'America/New_York');
  return [year, month - 1, day];
};

// The newest `limit` bars of a symbol up to `end`, newest first as Alpaca sends them with sort=desc: in the regular
// session for the intraday ones, one a trading day for the daily.
function barsOf(symbol: string, timeframe: string, end: number, limit: number) {
  const stepMinutes = STEP_MINUTES[timeframe];
  const times: number[] = [];
  if (stepMinutes !== undefined) {
    const step = stepMinutes * MINUTE_MS;
    for (let at = Math.floor(end / step) * step; times.length < limit && at > end - 400 * DAY_MS; at -= step) {
      const { hour, minute } = zonedParts(at, 'America/New_York');
      if (sessionOf(at) === 'regular' && hour * 60 + minute >= OPEN_MINUTE) times.push(at);
    }
  } else {
    for (let at = end; times.length < limit && at > end - 40 * 365 * DAY_MS; at -= DAY_MS) if (tradingDay(at)) times.push(Date.UTC(...ymd(at), NY_MIDNIGHT_UTC_HOUR));
  }
  const stepMs = (stepMinutes ?? 24 * 60) * MINUTE_MS;
  // Each bar's close walks back from the base price, the same for the same moment whatever the page.
  let close = basePrice(symbol);
  return times.map((at) => {
    const bar = { t: new Date(at).toISOString(), ...barAt(symbol, Math.round(at / stepMs), stepMs, close) };
    close = round(bar.o * (1 + (noise(`${symbol}:${at}:gap`) - 0.5) * 0.002));
    return bar;
  });
}

export type FakeAlpaca = { url: string; close: () => Promise<void> };

// tradeEveryMs: how often each stock streamed trades, a small step from its last price.
export async function startFakeAlpaca({ now = Date.now, tradeEveryMs = 1000 }: { now?: () => number; tradeEveryMs?: number } = {}): Promise<FakeAlpaca> {
  const last = new Map<string, number>();
  const lastOf = (symbol: string) => last.get(symbol) ?? basePrice(symbol);
  let ticks = 0;
  const app = Fastify();
  await app.register(websocket);

  app.get<{ Querystring: { symbols?: string } }>('/v2/stocks/snapshots', async (request) => {
    const at = new Date(now() - DELAY_MS).toISOString();
    const symbols = (request.query.symbols ?? '').split(',').filter(priced);
    return Object.fromEntries(
      symbols.map((symbol) => {
        const [today, yesterday] = barsOf(symbol, '1Day', now(), 2);
        return [symbol, { latestTrade: { p: lastOf(symbol), t: at, c: ['@'], z: 'C' }, dailyBar: today, prevDailyBar: yesterday }];
      }),
    );
  });
  app.get<{ Querystring: { symbols?: string; timeframe?: string; end?: string; limit?: string } }>('/v2/stocks/bars', async (request) => {
    const { symbols = '', timeframe = '1Day', end, limit = '1000' } = request.query;
    const until = Math.min(end ? Date.parse(end) : now(), now() - DELAY_MS);
    return { bars: Object.fromEntries(symbols.split(',').filter(priced).map((symbol) => [symbol, barsOf(symbol, timeframe, until, Number(limit))])), next_page_token: null };
  });
  // The news, a page and a stream on the same path: none to read, the stream connected, authenticated, subscribed and quiet.
  app.route({
    method: 'GET',
    url: '/v1beta1/news',
    handler: async () => ({ news: [], next_page_token: null }),
    wsHandler: (socket) => {
      const send = (...messages: unknown[]) => socket.send(JSON.stringify(messages));
      send({ T: 'success', msg: 'connected' });
      socket.on('message', (data: Buffer) => {
        const message = JSON.parse(String(data)) as { action: string; news?: string[] };
        send(message.action === 'auth' ? { T: 'success', msg: 'authenticated' } : { T: 'subscription', news: message.news ?? [] });
      });
    },
  });
  app.get('/v2/delayed_sip', { websocket: true }, (socket) => {
    const held = new Set<string>();
    const send = (...messages: unknown[]) => socket.send(JSON.stringify(messages));
    send({ T: 'success', msg: 'connected' });
    socket.on('message', (data: Buffer) => {
      const message = JSON.parse(String(data)) as { action: string; trades?: string[] };
      if (message.action === 'auth') return send({ T: 'success', msg: 'authenticated' });
      for (const symbol of message.trades ?? []) {
        if (message.action === 'subscribe') held.add(symbol);
        else held.delete(symbol);
      }
      send({ T: 'subscription', trades: [...held], bars: [...held] });
    });
    const timer = setInterval(() => {
      ticks++;
      const at = new Date(now() - DELAY_MS).toISOString();
      const trades = [...held].map((symbol) => {
        const price = round(lastOf(symbol) * (1 + (noise(`${symbol}:${ticks}:tick`) - 0.5) * 0.002));
        last.set(symbol, price);
        return { T: 't', S: symbol, p: price, t: at, c: ['@'], z: 'C' };
      });
      if (trades.length > 0) send(...trades);
    }, tradeEveryMs);
    socket.on('close', () => clearInterval(timer));
  });

  await app.listen({ host: '127.0.0.1', port: 0 });
  return { url: `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`, close: () => app.close() };
}
