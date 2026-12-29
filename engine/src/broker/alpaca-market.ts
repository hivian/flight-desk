import { z } from 'zod';
import { messageOf } from '../../../shared/errors.ts';
import { t } from '../../../shared/text.ts';
import type { Bar, ChartSession, Instrument, MarketFeed, Period, Preset, Quote, QuoteSession, ScanCode, ScanMarket, ScanRow, SymbolMatch, WatchItem } from '../../../shared/schemas.ts';
import { addDays, deskTimeZone, MINUTE_MS, pad, zonedParts, zonedTime } from '../../../shared/time.ts';
import { foldedPage, foldOf, onFoldedBar, type MarketDay } from './folded-bars.ts';

// Alpaca's market data, read only: the bars and last prices of US stocks for the Simulation on real prices and for the
// lab's harvest. Never its trading API. The free plan serves the consolidated tape (SIP) 15 minutes late, history and
// stream alike, so both join on the same clock. Measured on 20 Dec. 2026 with a free key: 30 symbols on the stream
// (the 31st answered 405), one connection per stream (a second answered 406), 200 REST calls a minute
// (x-ratelimit-limit), daily history from 2016-01-04.
const DATA_URL = 'https://data.alpaca.markets';
const STREAM_URL = 'wss://stream.data.alpaca.markets/v2/delayed_sip';
const ALPACA_DELAY_MS = 15 * MINUTE_MS;
const STREAM_SYMBOLS = 30;
// The stocks past the stream's limit: their last price read again over REST, all of them in one call.
export const POLL_MS = MINUTE_MS;
// Pushed to the desk at most this often: a liquid stock trades many times a second.
const FLUSH_MS = 500;
const REQUEST_TIMEOUT_MS = 15_000;
const RECONNECT_MS = { min: 1_000, max: 30_000 };
const PAGE_BARS = 500;
const SNAPSHOT_BATCH = 100;
// Alpaca's history starts here (2016-01-04 for the stocks it held then): asked from its first day.
const HISTORY_START = '2016-01-01';
const ZONE = 'America/New_York';
const OPEN_MINUTE = 9 * 60 + 30;
const CLOSE_MINUTE = 16 * 60;
// NYSE's calendar (nyse.com/markets/hours-calendars, read 21 Dec. 2026): the days closed, and those closing at 13:00.
// ponytail: 2026 to 2028, as NYSE publishes them; add the next years when it does. Days before 2026 are not needed: a
// trade's session is read on the stream, live.
const NYSE_CLOSED = new Set([
  '2026-01-01', '2026-01-19', '2026-02-16', '2026-04-03', '2026-05-25', '2026-06-19', '2026-07-03', '2026-09-07', '2026-11-26', '2026-12-25',
  '2027-01-01', '2027-01-18', '2027-02-15', '2027-03-26', '2027-05-31', '2027-06-18', '2027-07-05', '2027-09-06', '2027-11-25', '2027-12-24',
  '2028-01-17', '2028-02-21', '2028-04-14', '2028-05-29', '2028-06-19', '2028-07-04', '2028-09-04', '2028-11-23', '2028-12-25',
]);
const NYSE_EARLY_CLOSE = new Set(['2026-11-27', '2026-12-24', '2027-11-26', '2028-07-03', '2028-11-24']);
const EARLY_CLOSE_MINUTE = 13 * 60;
// The sale conditions of a trade the consolidated tape leaves out of the last sale, as Alpaca leaves them out of its
// bars' close (alpaca.markets/learn/stock-minute-bars, after the CTS and UTP specifications; codes as Alpaca's
// /v2/stocks/meta/conditions/trade lists them for each tape): average-price, derivatively priced, contingent, corrected
// close, cash, bunched sold, price variation, odd lot, official open and close, next day, prior reference, seller, and
// the trades sold out of sequence. B is an average price on tapes A and B (NYSE, regional), a bunched trade on C (Nasdaq).
const NOT_LAST_SALE = ['4', '7', '9', 'C', 'G', 'H', 'I', 'M', 'N', 'P', 'Q', 'R', 'U', 'V', 'Z'];
const NOT_LAST_SALE_BY_TAPE: Record<string, readonly string[]> = { A: [...NOT_LAST_SALE, 'B'], B: [...NOT_LAST_SALE, 'B'], C: [...NOT_LAST_SALE, 'W'] };
// Form T: a trade made outside the regular session.
const EXTENDED_HOURS = 'T';
// Splits only, as IBKR's TRADES bars: the lab pays the dividends itself (lab_company_event), from Eulerpool.
export const ALPACA_ADJUSTMENT = 'split';

export type AlpacaKeys = { key: string; secret: string };

// No bars of two weeks at Alpaca; its odd minutes are on the clock, not on the opening bell: both made of shorter ones.
const TIMEFRAME = {
  '1m': '1Min',
  '2m': '2Min',
  '3m': '3Min',
  '5m': '5Min',
  '10m': '10Min',
  '15m': '15Min',
  '30m': '30Min',
  '1h': '1Hour',
  '2h': '2Hour',
  '3h': '3Hour',
  '4h': '4Hour',
  '1D': '1Day',
  '1W': '1Week',
  '1M': '1Month',
  '3M': '3Month',
  '6M': '6Month',
  '1Y': '12Month',
} satisfies Partial<Record<Preset, string>>;
const isServed = (period: Period): period is keyof typeof TIMEFRAME => period in TIMEFRAME;
const NYSE_DAY: MarketDay = { zone: ZONE, open: OPEN_MINUTE };
const STEP_MINUTES: Partial<Record<Period, number>> = { '1m': 1, '2m': 2, '3m': 3, '5m': 5, '10m': 10, '15m': 15, '30m': 30, '1h': 60, '2h': 120, '3h': 180, '4h': 240 };

const PROBLEMS: Record<number, string> = {
  402: 'Alpaca keys refused: check them in Settings › Data.',
  405: 'Alpaca streams 30 symbols at most: the others update every minute.',
  406: 'Another app is already using these Alpaca keys, which open only one quote stream. Close it.',
  409: 'These Alpaca keys do not give access to delayed quotes (SIP feed).',
};
const NOT_COVERED = 'Alpaca covers US stocks only: no price for {symbol} in the Simulation.';

const RawBar = z.object({ t: z.string(), o: z.number(), h: z.number(), l: z.number(), c: z.number(), v: z.number() });
type RawBar = z.infer<typeof RawBar>;
const BarsBySymbol = z.record(z.string(), z.array(RawBar)).nullable();
const BarsPage = z.object({ bars: BarsBySymbol.catch({}), next_page_token: z.string().nullable().optional() });
// Where a page without a bar leads to the one before it: one that cannot be read is an error, not a page to skip.
const ReadableBarsPage = BarsPage.extend({ bars: BarsBySymbol });
const Auction = z.object({ p: z.number(), s: z.number() });
const AuctionsPage = z.object({
  auctions: z.record(z.string(), z.array(z.object({ d: z.string(), c: z.array(Auction).nullable().catch(null) }))).nullable().catch({}),
  next_page_token: z.string().nullable().optional(),
});
const Conditions = z.array(z.string()).catch([]).default([]);
const Snapshot = z.object({
  latestTrade: z.object({ p: z.number(), t: z.string(), c: Conditions, z: z.string().optional() }).nullable().optional(),
  minuteBar: RawBar.nullable().optional(),
  dailyBar: RawBar.nullable().optional(),
  prevDailyBar: RawBar.nullable().optional(),
});
const Snapshots = z.record(z.string(), Snapshot.nullable().catch(null));
const Mover = z.object({ symbol: z.string() });
const Movers = z.object({ gainers: z.array(Mover).catch([]), losers: z.array(Mover).catch([]) });
const Actives = z.object({ most_actives: z.array(Mover).catch([]) });
const Control = z.object({ T: z.string(), msg: z.string().optional(), code: z.number().optional() });
const Trade = z.object({ T: z.literal('t'), S: z.string(), p: z.number(), t: z.string(), c: Conditions, z: z.string().optional() });
const MinuteBar = RawBar.extend({ T: z.literal('b'), S: z.string() });
const Subscription = z.object({ T: z.literal('subscription'), trades: z.array(z.string()).catch([]) });

type Fetch = typeof fetch;

async function getJson(keys: AlpacaKeys, path: string, params: Record<string, string>, fetcher: Fetch): Promise<unknown> {
  const url = new URL(path, DATA_URL);
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
  const response = await fetcher(url, { headers: { 'APCA-API-KEY-ID': keys.key, 'APCA-API-SECRET-KEY': keys.secret }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  if (!response.ok) {
    const said = await response.text().catch(() => '');
    throw new Error(t('Alpaca answered {status}: {message}', { status: response.status, message: said.slice(0, 200).trim() }));
  }
  return response.json();
}

const KEYS_REFUSED = 'Alpaca refuses these keys: check the Key ID and the Secret Key.';

// Keys tried before the desk keeps them: one snapshot of the market data, read-only.
export async function checkAlpacaKeys(keys: AlpacaKeys, fetcher: Fetch = fetch): Promise<void> {
  const url = new URL('/v2/stocks/snapshots?symbols=SPY&feed=delayed_sip', DATA_URL);
  const response = await fetcher(url, { headers: { 'APCA-API-KEY-ID': keys.key, 'APCA-API-SECRET-KEY': keys.secret }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }).catch((failure: unknown) => {
    throw new Error(t('Alpaca unreachable, keys not checked: {error}', { error: messageOf(failure) }));
  });
  if (response.status === 401 || response.status === 403) throw new Error(KEYS_REFUSED);
  if (!response.ok) throw new Error(t('Alpaca answered {status}: keys not checked, try again.', { status: response.status }));
}

// The New York calendar day of an instant, stamped at its midnight UTC: a daily bar's time, as IBKR's and the lab's.
const nyDayStamp = (at: number) => {
  const { year, month, day } = zonedParts(at, ZONE);
  return Date.UTC(year, month - 1, day);
};
// A moment's New York minute, with its day's close: 13:00 on an early close, null on a day closed.
const nyClock = (at: number) => {
  const { year, month, day, hour, minute } = zonedParts(at, ZONE);
  const date = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return { minute: hour * 60 + minute, close: NYSE_CLOSED.has(date) ? null : NYSE_EARLY_CLOSE.has(date) ? EARLY_CLOSE_MINUTE : CLOSE_MINUTE };
};
// The regular session, 09:30 to 16:00 New York (13:00 on an early close, none on a holiday). An hour bar is Alpaca's,
// on the clock: the one of 09:00 holds the last half hour of the pre-market.
const inRegular = (at: number, period: Period) => {
  const { minute, close } = nyClock(at);
  const step = STEP_MINUTES[period] ?? 1;
  return close !== null && minute + step > OPEN_MINUTE && minute < close;
};
// A holiday is after-hours all day: no regular session to wait for there.
export function sessionOf(at: number): QuoteSession {
  const { minute, close } = nyClock(at);
  return close === null || minute >= close ? 'post' : minute < OPEN_MINUTE ? 'pre' : 'regular';
}
// The US market now and its next sessions, for Hermes: with no calendar given, a model made one up ("closed today" on an
// open 24 Dec., 2026). Written in the desk's zone, the day named: he quotes them as they are.
const SESSIONS_AHEAD = 4;
export function usMarket(at: number) {
  const { year, month, day } = zonedParts(at, ZONE);
  const sessions: { opens: number; closes: number; early: boolean }[] = [];
  for (let date = `${year}-${pad(month)}-${pad(day)}`; sessions.length < SESSIONS_AHEAD; date = addDays(date, 1)) {
    const weekend = [0, 6].includes(new Date(date).getUTCDay());
    if (weekend || NYSE_CLOSED.has(date)) continue;
    const [y, m, d] = date.split('-').map(Number) as [number, number, number];
    const early = NYSE_EARLY_CLOSE.has(date);
    const closes = zonedTime(ZONE, y, m, d, 0, early ? EARLY_CLOSE_MINUTE : CLOSE_MINUTE);
    if (closes > at) sessions.push({ opens: zonedTime(ZONE, y, m, d, 0, OPEN_MINUTE), closes, early });
  }
  const dayName = new Intl.DateTimeFormat('en-US', { timeZone: deskTimeZone, weekday: 'long' });
  const clock = new Intl.DateTimeFormat('sv-SE', { timeZone: deskTimeZone, dateStyle: 'short', timeStyle: 'short' });
  return {
    market: 'NYSE and Nasdaq, regular hours',
    timeZone: deskTimeZone,
    now: `${dayName.format(at)} ${clock.format(at)}`,
    open: sessions[0]!.opens <= at,
    sessions: sessions.map(({ opens, closes, early }) => `${dayName.format(opens)} ${clock.format(opens)} to ${clock.format(closes).slice(-5)}${early ? ' (early close)' : ''}`),
  };
}
// The session a trade sets the last price of, null for one the tape leaves out of the last sale; a Form T trade is the
// extended hours', out of them when stamped in the regular session (reported late).
function printSession(at: number, conditions: readonly string[], tape = 'C'): QuoteSession | null {
  const excluded = NOT_LAST_SALE_BY_TAPE[tape] ?? NOT_LAST_SALE_BY_TAPE.C!;
  if (conditions.some((condition) => excluded.includes(condition))) return null;
  const session = sessionOf(at);
  return conditions.includes(EXTENDED_HOURS) && session === 'regular' ? null : session;
}

const intraday = (period: Period) => STEP_MINUTES[period] !== undefined;
const toBar = (raw: RawBar, period: Period): Bar => {
  const at = Date.parse(raw.t);
  return { time: intraday(period) ? at : nyDayStamp(at), open: raw.o, high: raw.h, low: raw.l, close: raw.c, volume: raw.v };
};

// The bar a moment falls in: an intraday one on Alpaca's clock (from New York's midnight), a day at its date, a week
// on its Monday, a month on its first day.
export function bucketOf(at: number, period: Period): number {
  const step = STEP_MINUTES[period];
  if (step !== undefined) {
    const { year, month, day } = zonedParts(at, ZONE);
    const midnight = zonedTime(ZONE, year, month, day);
    return midnight + Math.floor((at - midnight) / (step * MINUTE_MS)) * step * MINUTE_MS;
  }
  const { year, month, day, weekday } = zonedParts(at, ZONE);
  if (period === '1D') return Date.UTC(year, month - 1, day);
  if (period === '1W') return Date.UTC(year, month - 1, day - weekday);
  const months = { '1M': 1, '3M': 3, '6M': 6, '1Y': 12 }[period as '1M'] ?? 1;
  return Date.UTC(year, month - 1 - ((month - 1) % months), 1);
}

// A page of a stock's bars, oldest first, ending before `to` (now less the plan's 15 minutes when absent), empty only
// where its history starts. Alpaca counts a page in bars of every hour, and a stock traded each minute has 990 between two
// regular sessions, the night with them (NVDA, 29 Dec. 2026): a page of those alone is no answer, so the next one is read,
// until a bar of the session or until Alpaca has no more. `next_page_token` alone says so: a page may be short and not the
// last. An earlier `to` would not do: it may ask for another company (`firstDayOf`). A `limit` asked for is one page,
// whatever it holds.
export async function alpacaBars(keys: AlpacaKeys, symbol: string, period: keyof typeof TIMEFRAME, options: { to?: number; session?: ChartSession; now: number; limit?: number; fetcher?: Fetch }): Promise<Bar[]> {
  const end = Math.min(options.to === undefined ? Number.POSITIVE_INFINITY : options.to - 1, options.now - ALPACA_DELAY_MS);
  const params = { symbols: symbol, timeframe: TIMEFRAME[period], start: HISTORY_START, end: new Date(end).toISOString(), limit: String(options.limit ?? PAGE_BARS), adjustment: ALPACA_ADJUSTMENT, feed: 'sip', sort: 'desc' };
  let token: string | null | undefined;
  do {
    const body = ReadableBarsPage.parse(await getJson(keys, '/v2/stocks/bars', token ? { ...params, page_token: token } : params, options.fetcher ?? fetch));
    const bars = (body.bars?.[symbol] ?? []).map((raw) => toBar(raw, period)).reverse();
    const kept = options.session === 'extended' || !intraday(period) ? bars : bars.filter((bar) => inRegular(bar.time, period));
    if (kept.length > 0) return kept;
    token = body.next_page_token;
  } while (token && options.limit === undefined);
  return [];
}

// The first day of the company a ticker names now, null when Alpaca holds no bar of it. Alpaca answers for the company it
// finds under the ticker over the period asked, its former names followed (META, once FB): a period that ends before that
// first day is another company's (SPCX, an ETF at 22 until SpaceX took the ticker on 12 June 2026, at 150), whatever its
// `asof` says (measured on 28 Dec. 2026).
async function firstDayOf(keys: AlpacaKeys, symbol: string, now: number, fetcher: Fetch): Promise<number | null> {
  const end = new Date(now - ALPACA_DELAY_MS).toISOString();
  const body = BarsPage.parse(await getJson(keys, '/v2/stocks/bars', { symbols: symbol, timeframe: TIMEFRAME['1D'], start: HISTORY_START, end, limit: '1', adjustment: ALPACA_ADJUSTMENT, feed: 'sip', sort: 'asc' }, fetcher));
  const first = body.bars?.[symbol]?.[0];
  return first ? toBar(first, '1D').time : null;
}

// A stock's daily bars from `from` to `until`, every page, for the lab's harvest.
// Every page of a daily request, in order.
async function allPages<T>(keys: AlpacaKeys, path: string, params: Record<string, string>, fetcher: Fetch, read: (body: unknown) => { rows: T[]; next: string | null | undefined }): Promise<T[]> {
  const rows: T[] = [];
  let token: string | null | undefined = null;
  do {
    const page = read(await getJson(keys, path, token ? { ...params, page_token: token } : params, fetcher));
    rows.push(...page.rows);
    token = page.next;
  } while (token);
  return rows;
}

// A stock's daily bars, split-adjusted, their close the closing auction's (the official close). Alpaca's own daily
// close is its last trade of the day, and a late print takes it now and then: CVX on 16 March 2020 closed at 69.70 in
// the NYSE's auction at 16:04, Alpaca's bar at 75.64, an 18,000-share print on Nasdaq at 16:07 (20 such days of more
// than 1 % over the universe, 2019 to 2026, none left once corrected). The auction is the largest closing print, at the
// raw price: the day's split factor is the adjusted close over the raw one.
export async function alpacaDailyBars(keys: AlpacaKeys, symbol: string, from: number, until: number, fetcher: Fetch = fetch): Promise<Bar[]> {
  const range = { symbols: symbol, start: new Date(from).toISOString(), end: new Date(until).toISOString(), limit: '10000', feed: 'sip' };
  const bars = (adjustment: string) =>
    allPages(keys, '/v2/stocks/bars', { ...range, timeframe: '1Day', adjustment }, fetcher, (body) => {
      const page = BarsPage.parse(body);
      return { rows: (page.bars?.[symbol] ?? []).map((raw) => toBar(raw, '1D')), next: page.next_page_token };
    });
  const adjusted = await bars(ALPACA_ADJUSTMENT);
  const rawClose = new Map((await bars('raw')).map((bar) => [bar.time, bar.close]));
  const auctions = await allPages(keys, '/v2/stocks/auctions', range, fetcher, (body) => {
    const page = AuctionsPage.parse(body);
    return { rows: page.auctions?.[symbol] ?? [], next: page.next_page_token };
  });
  const official = new Map(auctions.flatMap((day) => {
    const cross = (day.c ?? []).reduce<z.infer<typeof Auction> | null>((best, print) => (best === null || print.s > best.s ? print : best), null);
    return cross ? [[Date.parse(day.d), cross.p] as const] : [];
  }));
  return adjusted.map((bar) => {
    const closed = official.get(bar.time);
    const raw = rawClose.get(bar.time);
    if (closed === undefined || !raw) return bar;
    const close = (closed * bar.close) / raw;
    return { ...bar, close, high: Math.max(bar.high, close), low: Math.min(bar.low, close) };
  });
}

type Snap = z.infer<typeof Snapshot>;
async function snapshots(keys: AlpacaKeys, symbols: readonly string[], fetcher: Fetch): Promise<Map<string, Snap>> {
  const found = new Map<string, Snap>();
  for (let i = 0; i < symbols.length; i += SNAPSHOT_BATCH) {
    const batch = symbols.slice(i, i + SNAPSHOT_BATCH);
    const body = Snapshots.parse(await getJson(keys, '/v2/stocks/snapshots', { symbols: batch.join(','), feed: 'delayed_sip' }, fetcher));
    for (const [symbol, snap] of Object.entries(body)) if (snap?.latestTrade) found.set(symbol, snap);
  }
  return found;
}

// A ticker Alpaca may know: a plain US one in dollars, a share class after a dot (BRK.B); the desk's own marks (NQ1!,
// SPX.IND, BTC.USD, VOD.GBP) are not.
const US_TICKER = /^[A-Z]{1,5}(\.[A-Z])?$/;
const usTicker = (symbol: string, currency: string) => currency === 'USD' && US_TICKER.test(symbol);

type StreamOptions = AlpacaKeys & {
  log: (line: string) => void;
  connect?: (url: string) => WebSocket;
  onTrade: (symbol: string, price: number, at: number, session: QuoteSession) => void;
  onMinute: (symbol: string, bar: Bar) => void;
  // The stream authenticated again after a cut, or changed state.
  onState: (reconnected: boolean) => void;
  limit?: number;
};

// The delayed SIP stream, one connection for the engine: the symbols wanted, the first `limit` of them subscribed in
// that order, again after each cut, which is retried a little later each time.
export function createAlpacaStream({ key, secret, log, connect = (url) => new WebSocket(url), onTrade, onMinute, onState, limit = STREAM_SYMBOLS }: StreamOptions) {
  let socket: WebSocket | null = null;
  let authenticated = false;
  let everLive = false;
  let problem: string | null = null;
  let wanted: string[] = [];
  let subscribed: string[] = [];
  let backoff = RECONNECT_MS.min;
  let reconnect: NodeJS.Timeout | null = null;
  let closed = false;

  const send = (message: object) => socket?.send(JSON.stringify(message));
  // Off first, then on: the plan counts the symbols held at once.
  const sync = () => {
    if (!authenticated) return;
    const target = wanted.slice(0, limit);
    const off = subscribed.filter((symbol) => !target.includes(symbol));
    const on = target.filter((symbol) => !subscribed.includes(symbol));
    if (off.length > 0) send({ action: 'unsubscribe', trades: off, bars: off });
    if (on.length > 0) send({ action: 'subscribe', trades: on, bars: on });
    subscribed = target;
  };

  const receive = (message: unknown) => {
    const trade = Trade.safeParse(message);
    if (trade.success) {
      const at = Date.parse(trade.data.t);
      const session = printSession(at, trade.data.c, trade.data.z);
      // A print the tape keeps out of the last sale moves neither the price, the fills, nor the live bar.
      return session === null ? undefined : onTrade(trade.data.S, trade.data.p, at, session);
    }
    const bar = MinuteBar.safeParse(message);
    if (bar.success) return onMinute(bar.data.S, toBar(bar.data, '1m'));
    const subscription = Subscription.safeParse(message);
    if (subscription.success) {
      subscribed = subscription.data.trades;
      return;
    }
    const control = Control.safeParse(message);
    if (!control.success) return;
    const { T, msg: said, code } = control.data;
    if (T === 'success' && said === 'connected') send({ action: 'auth', key, secret });
    else if (T === 'success' && said === 'authenticated') {
      const reconnected = everLive;
      authenticated = everLive = true;
      problem = null;
      backoff = RECONNECT_MS.min;
      subscribed = [];
      sync();
      log('quote stream open');
      onState(reconnected);
    } else if (T === 'error') {
      problem = (code !== undefined && PROBLEMS[code]) || `Alpaca: ${said ?? 'unknown error'}`;
      log(`${problem} (code ${code ?? '?'})`);
      onState(false);
    }
  };

  const open = () => {
    reconnect = null;
    const ws = connect(STREAM_URL);
    socket = ws;
    ws.onmessage = (event) => {
      try {
        const parsed: unknown = JSON.parse(String(event.data));
        for (const message of Array.isArray(parsed) ? parsed : [parsed]) receive(message);
      } catch (failure) {
        log(`Alpaca message unreadable: ${messageOf(failure)}`);
      }
    };
    ws.onclose = () => {
      if (socket !== ws) return;
      socket = null;
      if (authenticated) log('quote stream cut, reconnecting');
      authenticated = false;
      subscribed = [];
      onState(false);
      if (closed) return;
      reconnect = setTimeout(open, backoff);
      backoff = Math.min(backoff * 2, RECONNECT_MS.max);
    };
  };
  open();

  return {
    // The symbols in priority order: the first `limit` are streamed.
    want(symbols: readonly string[]) {
      wanted = [...symbols];
      sync();
    },
    streamed: (): readonly string[] => (authenticated ? subscribed : []),
    state: () => ({ state: authenticated ? ('live' as const) : socket ? ('connecting' as const) : ('offline' as const), problem }),
    close() {
      closed = true;
      if (reconnect) clearTimeout(reconnect);
      socket?.close();
    },
  };
}

// `unread`: not read from Alpaca yet, or its last read failed.
type Series = { symbol: string; period: keyof typeof TIMEFRAME; session: ChartSession; bar: Bar | null; from: number; listeners: Set<(bar: Bar) => void>; dirty: boolean; unread: boolean };
type MarketOptions = AlpacaKeys & {
  now: () => number;
  log: (line: string) => void;
  // A stock's name, when the desk knows it (its lists, the lab's universe): Alpaca's market data gives none.
  nameOf?: (symbol: string) => string | null;
  connect?: (url: string) => WebSocket;
  fetcher?: Fetch;
  limit?: number;
};

// The real US market for the Simulation: the stocks followed, their bars and last prices from Alpaca, the chart's live
// bar built on the stream's minutes from the last bar of the history, so the two join without a jump. A stock Alpaca
// does not price stays listed, unavailable: no simulated price stands in for a real one.
export function createAlpacaMarket({ key, secret, now, log, nameOf = () => null, connect, fetcher = fetch, limit = STREAM_SYMBOLS }: MarketOptions) {
  const keys = { key, secret };
  const instruments = new Map<string, Instrument>();
  const quotes = new Map<string, Quote>();
  const previousClose = new Map<string, number | null>();
  const pending = new Map<string, Quote>();
  const series = new Map<string, Series>();
  // The stream's latest minutes of each stock, for a chart opened between two of them.
  const minutes = new Map<string, Bar[]>();
  const quoteListeners = new Set<(quote: Quote) => void>();
  const stateListeners = new Set<() => void>();
  let priority: string[] = [];
  let pollProblem: string | null = null;

  const priced = (symbol: string) => instruments.get(symbol)?.quotes === 'alpaca';
  // Kept an hour: a stock may be listed, and take a ticker, while the engine runs.
  const firstDays = new Map<string, { until: number; day: Promise<number | null> }>();
  const firstDay = (symbol: string) => {
    const kept = firstDays.get(symbol);
    if (kept && now() < kept.until) return kept.day;
    const day = firstDayOf(keys, symbol, now(), fetcher);
    firstDays.set(symbol, { until: now() + 3_600_000, day });
    day.catch(() => firstDays.delete(symbol));
    return day;
  };
  const tellState = () => stateListeners.forEach((listener) => listener());

  // The live bar starts from the history's last bar up to the minute the plan lets REST read, then takes the stream's
  // minutes from there: none counted twice, none skipped while the stream holds the stock.
  async function seed(entry: Series): Promise<void> {
    const from = Math.floor((now() - ALPACA_DELAY_MS) / MINUTE_MS) * MINUTE_MS;
    const [last] = (await alpacaBars(keys, entry.symbol, entry.period, { to: from, session: entry.session, now: now(), limit: 1, fetcher })).slice(-1);
    entry.from = from;
    entry.bar = last && last.time === bucketOf(from - 1, entry.period) ? { ...last } : null;
    for (const minute of minutes.get(entry.symbol) ?? []) addMinute(entry, minute);
    entry.dirty = entry.bar !== null;
  }

  // A live bar never read takes nothing from the stream: a read that fails is done again with the minute's poll. Nothing is
  // read for a stock Alpaca does not price, or not yet: its ticker may be another company's there (MC, LVMH in Paris).
  function readLive(entry: Series): void {
    if (!priced(entry.symbol)) return;
    entry.unread = false;
    seed(entry).catch((failure: unknown) => {
      entry.unread = true;
      log(`live candle of ${entry.symbol} not read: ${messageOf(failure)}`);
    });
  }

  function addMinute(entry: Series, minute: Bar): void {
    if (minute.time < entry.from || (entry.session === 'regular' && !inRegular(minute.time, '1m'))) return;
    const time = bucketOf(minute.time, entry.period);
    const bar = entry.bar;
    if (bar && bar.time === time) {
      entry.bar = { ...bar, high: Math.max(bar.high, minute.high), low: Math.min(bar.low, minute.low), close: minute.close, volume: bar.volume + minute.volume };
    } else if (!bar || time > bar.time) {
      entry.bar = { ...minute, time };
    } else return;
    entry.dirty = true;
  }

  const onTrade = (symbol: string, price: number, at: number, session: QuoteSession) => {
    if (!priced(symbol)) return;
    pending.set(symbol, { symbol, last: price, previousClose: previousClose.get(symbol) ?? null, session });
    for (const entry of series.values()) {
      const bar = entry.bar;
      if (entry.symbol !== symbol || at < entry.from || (entry.session === 'regular' && !inRegular(at, '1m'))) continue;
      const time = bucketOf(at, entry.period);
      // The trade's price on the bar, its volume left to the minute's bar, which counts only the trades bars take.
      if (bar && bar.time === time) entry.bar = { ...bar, high: Math.max(bar.high, price), low: Math.min(bar.low, price), close: price };
      else if (!bar || time > bar.time) entry.bar = { time, open: price, high: price, low: price, close: price, volume: 0 };
      entry.dirty = true;
    }
  };
  const onMinute = (symbol: string, minute: Bar) => {
    const kept = [...(minutes.get(symbol) ?? []).filter((m) => m.time !== minute.time), minute].slice(-60);
    minutes.set(symbol, kept);
    for (const entry of series.values()) if (entry.symbol === symbol) addMinute(entry, minute);
  };

  const stream = createAlpacaStream({
    key,
    secret,
    log,
    ...(connect ? { connect } : {}),
    limit,
    onTrade,
    onMinute,
    // Back after a cut: the live bars read again from REST, the minutes missed meanwhile with them.
    onState: (reconnected) => {
      if (reconnected) for (const entry of series.values()) readLive(entry);
      tellState();
    },
  });

  const flush = setInterval(() => {
    for (const quote of pending.values()) {
      quotes.set(quote.symbol, quote);
      quoteListeners.forEach((listener) => listener(quote));
    }
    pending.clear();
    for (const entry of series.values()) {
      if (!entry.dirty || !entry.bar) continue;
      entry.dirty = false;
      const bar = { ...entry.bar };
      entry.listeners.forEach((listener) => listener(bar));
    }
  }, FLUSH_MS);
  flush.unref();

  // The last prices of the stocks Alpaca prices, in one call: the followed ones at first, then each minute those the
  // stream does not hold (past its limit, or while it is cut), marked as read so.
  async function poll(symbols: readonly string[], polled: boolean): Promise<void> {
    if (symbols.length === 0) return;
    const found = await snapshots(keys, symbols, fetcher);
    for (const [symbol, snap] of found) {
      previousClose.set(symbol, snap.prevDailyBar?.c ?? null);
      // The last trade when it is a last sale; else the latest minute's close, which Alpaca takes from the last sales.
      const trade = snap.latestTrade!;
      const session = printSession(Date.parse(trade.t), trade.c, trade.z);
      const minute = snap.minuteBar;
      const last = session !== null ? { price: trade.p, session } : minute ? { price: minute.c, session: sessionOf(Date.parse(minute.t)) } : null;
      if (!last) continue;
      const quote: Quote = { symbol, last: last.price, previousClose: snap.prevDailyBar?.c ?? null, session: last.session, ...(polled ? { polled: true } : {}) };
      quotes.set(symbol, quote);
      quoteListeners.forEach((listener) => listener(quote));
    }
  }
  const polledSymbols = () => {
    const streamed = new Set(stream.streamed());
    return [...instruments.keys()].filter((symbol) => priced(symbol) && !streamed.has(symbol));
  };
  // Which stocks Alpaca prices, in one call, their last prices with them; the stream told.
  async function resolve(items: readonly WatchItem[]): Promise<void> {
    const asked = items.filter((item) => usTicker(item.symbol, item.currency)).map((item) => item.symbol);
    const found = asked.length > 0 ? await snapshots(keys, asked, fetcher) : new Map<string, Snap>();
    for (const item of items) instruments.set(item.symbol, instrumentOf(item, found.has(item.symbol)));
    await poll([...found.keys()], false);
    resubscribe();
  }
  // The stocks followed while Alpaca failed, asked again with the minute's poll.
  const unresolved = new Map<string, WatchItem>();
  const polling = setInterval(() => {
    for (const entry of series.values()) if (entry.unread) readLive(entry);
    const retried = [...unresolved.values()];
    const resolved = retried.length > 0 ? resolve(retried).then(() => retried.forEach((item) => unresolved.delete(item.symbol))) : Promise.resolve();
    resolved.then(() => poll(polledSymbols(), true)).then(
      () => {
        if (pollProblem === null) return;
        pollProblem = null;
        tellState();
      },
      (failure: unknown) => {
        pollProblem = messageOf(failure);
        log(`quotes not read again: ${pollProblem}`);
        tellState();
      },
    );
  }, POLL_MS);
  polling.unref();

  // What the stream holds: the stocks in the desk's order (chart, positions, orders, alerts and lists shown), then the
  // other followed ones, Alpaca's alone.
  const resubscribe = () => {
    const ordered = [...new Set([...priority, ...instruments.keys()])].filter(priced);
    stream.want(ordered);
  };

  const instrumentOf = (item: WatchItem, covered: boolean): Instrument => ({
    symbol: item.symbol,
    name: nameOf(item.symbol) ?? item.symbol,
    currency: item.currency,
    exchange: item.primaryExchange,
    isin: null,
    minTick: 0.01,
    tickBands: [{ lowEdge: 0, increment: 0.0001 }, { lowEdge: 1, increment: 0.01 }],
    quotes: covered ? 'alpaca' : 'unavailable',
  });

  return {
    instruments: () => [...instruments.values()],
    // Followed in one call to Alpaca for all of them: the lists' stocks as the account opens. Alpaca unreachable or
    // refusing the keys, they are listed unavailable and asked again each minute: the account opens all the same.
    async followAll(items: readonly WatchItem[]): Promise<void> {
      const fresh = items.filter((item) => !instruments.has(item.symbol));
      try {
        await resolve(fresh);
      } catch (failure) {
        for (const item of fresh) {
          instruments.set(item.symbol, instrumentOf(item, false));
          if (usTicker(item.symbol, item.currency)) unresolved.set(item.symbol, item);
        }
        pollProblem = messageOf(failure);
        log(`quotes not read: ${pollProblem}`);
        tellState();
      }
    },
    async follow(item: WatchItem): Promise<Instrument> {
      await this.followAll([item]);
      return instruments.get(item.symbol)!;
    },
    unfollow(symbol: string): void {
      instruments.delete(symbol);
      unresolved.delete(symbol);
      resubscribe();
    },
    // A ticker typed, whole: Alpaca's market data has no search by name. Listed on "SMART", IBKR's routing, for the
    // other accounts to find it by its symbol and currency.
    async search(query: string, known: readonly SymbolMatch[]): Promise<SymbolMatch[]> {
      const wanted = query.trim().toUpperCase();
      const matches = known.filter((match) => match.symbol.startsWith(wanted) || match.name.toUpperCase().includes(wanted));
      if (!US_TICKER.test(wanted) || matches.some((match) => match.symbol === wanted)) return matches;
      const found = await snapshots(keys, [wanted], fetcher);
      return found.has(wanted) ? [{ symbol: wanted, name: nameOf(wanted) ?? wanted, currency: 'USD', exchange: 'SMART' }, ...matches] : matches;
    },
    // Alpaca's screener, US only: the day's movers and the most traded. No 52-week ranking there.
    async scan(code: ScanCode, market: ScanMarket): Promise<ScanRow[]> {
      if (market !== 'US') return [];
      let symbols: string[] = [];
      if (code === 'TOP_PERC_GAIN' || code === 'TOP_PERC_LOSE') {
        const movers = Movers.parse(await getJson(keys, '/v1beta1/screener/stocks/movers', { top: '50' }, fetcher));
        symbols = (code === 'TOP_PERC_GAIN' ? movers.gainers : movers.losers).map((row) => row.symbol);
      } else if (code === 'MOST_ACTIVE' || code === 'HOT_BY_VOLUME') {
        const by = code === 'MOST_ACTIVE' ? 'volume' : 'trades';
        symbols = Actives.parse(await getJson(keys, '/v1beta1/screener/stocks/most-actives', { by, top: '50' }, fetcher)).most_actives.map((row) => row.symbol);
      }
      // A stock already followed keeps its listing (an IBKR one from the lists): adding it from the scan is no second one.
      return symbols.map((symbol, i) => ({ rank: i + 1, symbol, name: nameOf(symbol) ?? symbol, currency: 'USD', exchange: instruments.get(symbol)?.exchange ?? 'SMART' }));
    },
    async bars(symbol: string, period: Period, to?: number, session: ChartSession = 'regular'): Promise<Bar[]> {
      if (!priced(symbol)) throw new Error(t(NOT_COVERED, { symbol }));
      if (!isServed(period)) return foldedPage(this, symbol, foldOf(period, NYSE_DAY), to, session);
      if (to === undefined) return alpacaBars(keys, symbol, period, { session, now: now(), fetcher });
      const first = await firstDay(symbol);
      return first !== null && to <= first ? [] : alpacaBars(keys, symbol, period, { session, now: now(), fetcher, to });
    },
    onBar(symbol: string, period: Period, listener: (bar: Bar) => void, session: ChartSession = 'regular'): () => void {
      if (!isServed(period)) return onFoldedBar(this, symbol, foldOf(period, NYSE_DAY), listener, session);
      const id = `${symbol}|${period}|${session}`;
      let entry = series.get(id);
      if (!entry) {
        entry = { symbol, period, session, bar: null, from: Number.POSITIVE_INFINITY, listeners: new Set(), dirty: false, unread: true };
        series.set(id, entry);
        readLive(entry);
      }
      const kept = entry;
      kept.listeners.add(listener);
      return () => {
        kept.listeners.delete(listener);
        if (kept.listeners.size === 0) series.delete(id);
      };
    },
    quote: (symbol: string): Quote | undefined => quotes.get(symbol),
    onQuote(listener: (quote: Quote) => void): () => void {
      quoteListeners.add(listener);
      return () => quoteListeners.delete(listener);
    },
    onState(listener: () => void): () => void {
      stateListeners.add(listener);
      return () => stateListeners.delete(listener);
    },
    // The desk's order of interest: the open charts, the positions, the working orders, then the alerts and lists shown.
    quoteOnly(symbols: ReadonlySet<string>): void {
      priority = [...symbols];
      resubscribe();
    },
    state(): MarketFeed {
      const { state, problem } = stream.state();
      return { source: 'alpaca', state, problem: problem ?? pollProblem, streamed: stream.streamed().length, polled: polledSymbols().length, limit };
    },
    close(): void {
      clearInterval(flush);
      clearInterval(polling);
      stream.close();
    },
  };
}
export type AlpacaMarket = ReturnType<typeof createAlpacaMarket>;
