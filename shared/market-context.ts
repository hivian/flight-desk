import type { Company } from './schemas.ts';

// A stock's market context, read from the broker when asked (engine/src/broker/ibkr-context.ts): whether it can be
// shorted, its options' implied volatility against the year, its strength against the indices, the market's regime,
// and the move its options price in. Hermes reads it with get_market_context; the bar shows it in a menu.
export type ShortableLevel = 'easy' | 'available' | 'hard';
export type MarketContext = {
  symbol: string;
  at: number;
  // IBKR's shortable tick: easy (3), available (2), hard (1); the shares available to borrow.
  shortable: { level: ShortableLevel | null; shares: number | null } | null;
  // The options' implied volatility, in percent: today's, its rank and percentile over the days read, the range.
  impliedVolatility: { currentPct: number; rankPct: number; percentilePct: number; lowPct: number; highPct: number; days: number } | null;
  // The stock's return against an index's, or its sector ETF's, over the last sessions, in percent.
  relativeStrength: { benchmark: string; sessions: number; stockPct: number; benchmarkPct: number; differencePct: number }[];
  // The market's regime: the VIX, and the S&P 500 against its 50- and 200-day averages.
  regime: { vix: number | null; spx: { last: number; ma50: number | null; ma200: number | null } | null };
  // The move the at-the-money straddle prices in, to the nearest expiry and to the first one after the next report.
  impliedMove: { kind: 'nearest' | 'earnings'; expiry: string; strike: number; straddle: number; spot: number; movePct: number }[];
};

const RS_SESSIONS = [20, 60, 120] as const;

// The ETF a stock is also read against: its industry's where one follows it closely, else its sector's SPDR (GICS
// names, as Eulerpool gives them). None without a sector, nor for a listing outside the dollar, which the exchange rate
// would blur.
const INDUSTRY_ETF: Record<string, string> = { 'Semiconductors & Semiconductor Equipment': 'SMH', Software: 'IGV', Biotechnology: 'XBI' };
const SECTOR_ETF: Record<string, string> = {
  'Information Technology': 'XLK',
  'Communication Services': 'XLC',
  'Consumer Discretionary': 'XLY',
  'Consumer Staples': 'XLP',
  Energy: 'XLE',
  Financials: 'XLF',
  'Health Care': 'XLV',
  Industrials: 'XLI',
  Materials: 'XLB',
  'Real Estate': 'XLRE',
  Utilities: 'XLU',
};
export function sectorEtf(company: Pick<Company, 'sector' | 'industry'> | null, currency: string | undefined): string | null {
  if (!company || currency !== 'USD') return null;
  return (company.industry && INDUSTRY_ETF[company.industry]) || (company.sector && SECTOR_ETF[company.sector]) || null;
}

// The return over the last `sessions` closes, in percent; null without enough closes.
export function returnPct(closes: readonly number[], sessions: number): number | null {
  const last = closes.at(-1);
  const before = closes.at(-1 - sessions);
  return last === undefined || before === undefined || before === 0 ? null : ((last - before) / before) * 100;
}

export function relativeStrength(stock: readonly number[], benchmark: readonly number[], name: string): MarketContext['relativeStrength'] {
  return RS_SESSIONS.flatMap((sessions) => {
    const stockPct = returnPct(stock, sessions);
    const benchmarkPct = returnPct(benchmark, sessions);
    return stockPct === null || benchmarkPct === null ? [] : [{ benchmark: name, sessions, stockPct, benchmarkPct, differencePct: stockPct - benchmarkPct }];
  });
}

// The implied volatility's place in its history: values as the broker gives them (0.35 for 35 %), the last one today's.
export function ivStats(values: readonly number[]): MarketContext['impliedVolatility'] {
  const kept = values.filter((value) => Number.isFinite(value) && value > 0);
  const current = kept.at(-1);
  if (current === undefined) return null;
  const low = Math.min(...kept);
  const high = Math.max(...kept);
  const below = kept.filter((value) => value < current).length;
  const pct = (ratio: number) => Math.round(ratio * 1000) / 10;
  return {
    currentPct: pct(current),
    rankPct: high === low ? 50 : pct((current - low) / (high - low)),
    percentilePct: pct(below / kept.length),
    lowPct: pct(low),
    highPct: pct(high),
    days: kept.length,
  };
}

export const movingAverage = (closes: readonly number[], sessions: number): number | null =>
  closes.length < sessions ? null : closes.slice(-sessions).reduce((sum, close) => sum + close, 0) / sessions;

export const shortableLevel = (value: number): ShortableLevel => (value > 2.5 ? 'easy' : value > 1.5 ? 'available' : 'hard');
export const impliedMovePct = (straddle: number, spot: number): number => (straddle / spot) * 100;

// The company's next report date on or after today, as its calendar gives it; null without one.
export const nextReportDate = (company: Company | null, today: string): string | null =>
  company?.earnings
    .map((report) => report.date)
    .filter((date) => date >= today)
    .sort()[0] ?? null;
