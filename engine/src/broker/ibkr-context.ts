import { BarSizeSetting, IBApiTickType, MarketDataType, SecType, WhatToShow, type Contract, type IBApiNext, type MarketDataUpdate } from '@stoqey/ib';
import { filter, firstValueFrom, take, timeout } from 'rxjs';
import { impliedMovePct, ivStats, movingAverage, nextReportDate, relativeStrength, sectorEtf, shortableLevel, type MarketContext } from '../../../shared/market-context.ts';
import type { Bar } from '../../../shared/schemas.ts';
import { MINUTE_MS } from '../../../shared/time.ts';
import { toBar } from './ibkr-mapping.ts';

// A stock's market context from IBKR: the shortable tick, a year of its options' implied volatility, the indices'
// closes for its relative strength and the regime, and the at-the-money straddles for the move its options price
// in. Each part on its own: one the broker refuses (an option quote without the subscription) leaves the others.
// The indices' closes are kept fifteen minutes, as they serve every stock.
const TICK_WAIT_MS = 8_000;
const LEVEL_WAIT_MS = 2_000;
const OPTION_QUOTE_MS = 6_000;
const YEAR = '1 Y';
const WEEK = '1 W';
const DATES_AS_EPOCH = 2;
const REGULAR_HOURS = 1;
const INDEX_TTL_MS = 15 * MINUTE_MS;
const INDEX: Record<'SPX' | 'NDX' | 'VIX', Contract> = {
  SPX: { symbol: 'SPX', secType: SecType.IND, exchange: 'CBOE', currency: 'USD' },
  NDX: { symbol: 'NDX', secType: SecType.IND, exchange: 'NASDAQ', currency: 'USD' },
  VIX: { symbol: 'VIX', secType: SecType.IND, exchange: 'CBOE', currency: 'USD' },
};
const MA_SHORT = 50;
const MA_LONG = 200;
const CALL = 'C';
const PUT = 'P';
const OPTION_MULTIPLIER = 100;
// Options come delayed without an OPRA subscription; off hours their quote is empty and the close stands in.
const QUOTE_TICKS = {
  bid: [IBApiTickType.BID, IBApiTickType.DELAYED_BID],
  ask: [IBApiTickType.ASK, IBApiTickType.DELAYED_ASK],
  last: [IBApiTickType.LAST, IBApiTickType.DELAYED_LAST],
  close: [IBApiTickType.CLOSE, IBApiTickType.DELAYED_CLOSE],
};

type Raw = Parameters<typeof toBar>[0];
const barsOf = (raw: Raw[]): Bar[] => raw.flatMap((entry) => {
  const bar = toBar(entry);
  return bar ? [bar] : [];
});

async function readDailyBars(ib: IBApiNext, contract: Contract, duration: string, what: WhatToShow = WhatToShow.TRADES): Promise<Bar[]> {
  const raw = (await ib.getHistoricalData(contract, undefined, duration, BarSizeSetting.DAYS_ONE, what, REGULAR_HOURS, DATES_AS_EPOCH)) as Raw[];
  return barsOf(raw);
}
const closesOf = (bars: Bar[]) => bars.map((bar) => bar.close);

// An index's or a sector ETF's daily bars, shared by every stock read against it.
const indexCache = new Map<string, { at: number; value: Promise<Bar[]> }>();
function keptBars(ib: IBApiNext, name: string, contract: Contract, duration: string, now: number): Promise<Bar[]> {
  const key = `${name}|${duration}`;
  const kept = indexCache.get(key);
  if (kept && now - kept.at < INDEX_TTL_MS) return kept.value;
  const value = readDailyBars(ib, contract, duration);
  indexCache.set(key, { at: now, value });
  value.catch(() => indexCache.delete(key));
  return value;
}
const indexCloses = (ib: IBApiNext, name: keyof typeof INDEX, duration: string, now: number) => keptBars(ib, name, INDEX[name], duration, now).then(closesOf);
const etfCloses = (ib: IBApiNext, etf: string, now: number) => keptBars(ib, etf, { symbol: etf, secType: SecType.STK, exchange: 'SMART', currency: 'USD' }, YEAR, now).then(closesOf);
// The S&P 500's year of daily bars, the one the relative strength reads: Hermes' calls are scored against it.
export const benchmarkBarsOf = (ib: IBApiNext, now: number) => keptBars(ib, 'SPX', INDEX.SPX, YEAR, now);

// The shortable ticks (generic tick 236) from a live subscription, closed once the shares to borrow came, or the
// level alone when they take too long; the ticks come seconds after the quote.
async function shortableOf(ib: IBApiNext, contract: Contract): Promise<MarketContext['shortable']> {
  const stream = ib.getMarketData(contract, '236', false, false);
  const until = (wanted: IBApiTickType, ms: number) => firstValueFrom(stream.pipe(filter((u: MarketDataUpdate) => u.all.has(wanted)), take(1), timeout(ms)));
  const update = await until(IBApiTickType.SHORTABLE_SHARES, TICK_WAIT_MS).catch(() => until(IBApiTickType.SHORTABLE, LEVEL_WAIT_MS).catch(() => null));
  if (!update) return null;
  const level = update.all.get(IBApiTickType.SHORTABLE)?.value;
  const shares = update.all.get(IBApiTickType.SHORTABLE_SHARES)?.value;
  return { level: typeof level === 'number' ? shortableLevel(level) : null, shares: typeof shares === 'number' ? shares : null };
}

const tickValue = (update: MarketDataUpdate, types: readonly IBApiTickType[]): number | null => {
  for (const type of types) {
    const value = update.all.get(type)?.value;
    if (typeof value === 'number' && value > 0) return value;
  }
  return null;
};

// An option's price from a delayed snapshot: the middle of its quote, or its last trade, or off hours its close;
// null when the broker gives none in time.
async function optionMid(ib: IBApiNext, contract: Contract): Promise<number | null> {
  try {
    const quoted = (u: MarketDataUpdate) => (tickValue(u, QUOTE_TICKS.bid) !== null && tickValue(u, QUOTE_TICKS.ask) !== null) || tickValue(u, QUOTE_TICKS.last) !== null || tickValue(u, QUOTE_TICKS.close) !== null;
    const update = await firstValueFrom(ib.getMarketData(contract, '', true, false).pipe(filter(quoted), take(1), timeout(OPTION_QUOTE_MS)));
    const bid = tickValue(update, QUOTE_TICKS.bid);
    const ask = tickValue(update, QUOTE_TICKS.ask);
    return bid !== null && ask !== null ? (bid + ask) / 2 : (tickValue(update, QUOTE_TICKS.last) ?? tickValue(update, QUOTE_TICKS.close));
  } catch {
    return null;
  }
}

const dateDigits = (date: string) => date.replaceAll('-', '');

// The at-the-money straddles: to the nearest expiry after today, and to the first expiry after the next report.
async function impliedMovesOf(ib: IBApiNext, contract: Contract, spot: number, today: string, earningsDate: string | null): Promise<MarketContext['impliedMove']> {
  if (contract.conId === undefined || !contract.symbol || spot <= 0) return [];
  const params = await ib.getSecDefOptParams(contract.symbol, '', SecType.STK, contract.conId).catch(() => []);
  const chain = params.find((p) => p.exchange === 'SMART') ?? params[0];
  if (!chain) return [];
  const expiries = [...chain.expirations].sort();
  const after = (date: string) => expiries.find((expiry) => expiry > dateDigits(date));
  const wanted: { kind: 'nearest' | 'earnings'; expiry: string | undefined }[] = [{ kind: 'nearest', expiry: after(today) }];
  if (earningsDate) wanted.push({ kind: 'earnings', expiry: after(earningsDate) });
  const strike = [...chain.strikes].sort((a, b) => Math.abs(a - spot) - Math.abs(b - spot))[0];
  if (strike === undefined) return [];
  const moves: MarketContext['impliedMove'] = [];
  // Delayed for the options alone: the stocks' subscriptions stay as they are, the type applies to the requests after it.
  ib.setMarketDataType(MarketDataType.DELAYED);
  for (const { kind, expiry } of wanted) {
    if (!expiry || moves.some((move) => move.expiry === expiry)) continue;
    const leg = (right: string): Contract => ({ symbol: contract.symbol, secType: SecType.OPT, exchange: 'SMART', currency: contract.currency ?? 'USD', lastTradeDateOrContractMonth: expiry, strike, right: right as Contract['right'], multiplier: OPTION_MULTIPLIER });
    const [call, put] = await Promise.all([optionMid(ib, leg(CALL)), optionMid(ib, leg(PUT))]);
    if (call === null || put === null) continue;
    const straddle = call + put;
    moves.push({ kind, expiry, strike, straddle, spot, movePct: impliedMovePct(straddle, spot) });
  }
  ib.setMarketDataType(MarketDataType.REALTIME);
  return moves;
}

type Deps = {
  ib: IBApiNext;
  contract: Contract;
  symbol: string;
  // The stock's daily bars, as the chart has them.
  dailyBars: () => Promise<Bar[]>;
  company: Parameters<typeof nextReportDate>[0];
  today: string;
  now: number;
};

export async function marketContextOf({ ib, contract, symbol, dailyBars, company, today, now }: Deps): Promise<MarketContext> {
  const etf = sectorEtf(company, contract.currency);
  const [stockBars, shortable, iv, spx, ndx, vix, sector] = await Promise.all([
    dailyBars().catch((): Bar[] => []),
    shortableOf(ib, contract),
    readDailyBars(ib, contract, YEAR, WhatToShow.OPTION_IMPLIED_VOLATILITY).then(closesOf).catch((): number[] => []),
    indexCloses(ib, 'SPX', YEAR, now).catch((): number[] => []),
    indexCloses(ib, 'NDX', YEAR, now).catch((): number[] => []),
    indexCloses(ib, 'VIX', WEEK, now).catch((): number[] => []),
    etf ? etfCloses(ib, etf, now).catch((): number[] => []) : [],
  ]);
  const stock = stockBars.map((bar) => bar.close);
  const spot = stock.at(-1) ?? 0;
  const impliedMove = await impliedMovesOf(ib, contract, spot, today, nextReportDate(company, today)).catch((): MarketContext['impliedMove'] => []);
  const spxLast = spx.at(-1);
  return {
    symbol,
    at: now,
    shortable,
    impliedVolatility: ivStats(iv),
    relativeStrength: [...relativeStrength(stock, spx, 'SPX'), ...relativeStrength(stock, ndx, 'NDX'), ...(etf ? relativeStrength(stock, sector, etf) : [])],
    regime: { vix: vix.at(-1) ?? null, spx: spxLast === undefined ? null : { last: spxLast, ma50: movingAverage(spx, MA_SHORT), ma200: movingAverage(spx, MA_LONG) } },
    impliedMove,
  };
}
