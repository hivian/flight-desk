import { mean, sum } from './numbers.ts';
import type { AccountDay, TradeSummary } from './schemas.ts';
import { DAY_MS, deskDay } from './time.ts';

const TRADING_DAYS_PER_YEAR = 252;
// Below this many traded days the Sharpe ratio is withheld: one winning trade among flat sessions would score high
// from the zeros alone.
export const SHARPE_MIN_DAYS = 5;
// Fewer trades than this in the period before, and a comparison with it says nothing.
export const MIN_BASELINE = 3;

// The periods the figures cover, in days back from now; all of them for none.
const WINDOW_DAYS = { all: null, '90': 90, '30': 30, '7': 7 } as const satisfies Record<string, number | null>;
export type Window = keyof typeof WINDOW_DAYS;

export type Closed = TradeSummary & { closedAt: number; pnl: number };
export type CurvePoint = { trade: Closed; pnl: number; r: number };
type Stats = {
  trades: number;
  wins: number;
  losses: number;
  winRate: number | null;
  // Base currency, net of commissions.
  pnl: number;
  // What the broker took on these trades, already out of the pnl.
  commissions: number;
  avgWin: number | null;
  avgLoss: number | null;
  profitFactor: number | null;
  maxDrawdown: number;
  // R over the trades whose decision names a stop, the only ones with an R.
  withR: number;
  totalR: number | null;
  expectancyR: number | null;
  bestStreak: number;
  // Positive: wins in a row up to the last trade; negative: losses.
  streak: number;
  curve: CurvePoint[];
  // How long the winners and the losers were held, on average, in ms; null without any.
  holdWin: number | null;
  holdLoss: number | null;
};
type SymbolResult = { symbol: string; pnl: number; trades: number };

const isClosed = (t: TradeSummary): t is Closed => t.closedAt !== null && t.pnl !== null;

export function closedTrades(trades: readonly TradeSummary[]): Closed[] {
  return trades.filter(isClosed).toSorted((a, b) => a.closedAt - b.closedAt);
}

// The trades of the window ending now, and those of the same span just before it, to compare against.
export function splitWindow(trades: readonly Closed[], days: number | null, now: number): { current: Closed[]; previous: Closed[] } {
  if (days === null) return { current: [...trades], previous: [] };
  const from = now - days * DAY_MS;
  return {
    current: trades.filter((t) => t.closedAt >= from && t.closedAt <= now),
    previous: trades.filter((t) => t.closedAt >= from - days * DAY_MS && t.closedAt < from),
  };
}

// The statistics of the trades, a win being a trade that ends in a net gain.
export function statsOf(trades: readonly Closed[]): Stats {
  const wins = trades.filter((t) => t.pnl > 0).map((t) => t.pnl);
  const losses = trades.filter((t) => t.pnl < 0).map((t) => t.pnl);
  const rs = trades.flatMap((t) => (t.r === null ? [] : [t.r]));
  let pnl = 0;
  let r = 0;
  let peak = 0;
  let maxDrawdown = 0;
  let run = 0;
  let bestStreak = 0;
  const curve = trades.map((trade) => {
    pnl += trade.pnl;
    r += trade.r ?? 0;
    peak = Math.max(peak, pnl);
    maxDrawdown = Math.max(maxDrawdown, peak - pnl);
    run = trade.pnl > 0 ? run + 1 : 0;
    bestStreak = Math.max(bestStreak, run);
    return { trade, pnl, r };
  });
  const last = trades.at(-1);
  const sign = last ? Math.sign(last.pnl) : 0;
  const tail = trades.toReversed().findIndex((t) => Math.sign(t.pnl) !== sign);
  const streak = sign === 0 ? 0 : sign * (tail === -1 ? trades.length : tail);
  return {
    trades: trades.length,
    wins: wins.length,
    losses: losses.length,
    winRate: trades.length ? wins.length / trades.length : null,
    pnl,
    commissions: sum(trades.map((t) => t.commissions)),
    avgWin: mean(wins),
    avgLoss: mean(losses),
    profitFactor: losses.length ? sum(wins) / -sum(losses) : null,
    maxDrawdown,
    withR: rs.length,
    totalR: rs.length ? sum(rs) : null,
    expectancyR: mean(rs),
    bestStreak,
    streak,
    curve,
    holdWin: mean(trades.filter((t) => t.pnl > 0).map((t) => t.closedAt - t.openedAt)),
    holdLoss: mean(trades.filter((t) => t.pnl < 0).map((t) => t.closedAt - t.openedAt)),
  };
}
// Annualised Sharpe ratio of the daily returns, each the day's P&L over the capital. Every weekday from the first day
// to the last is a session, a flat one at 0: the capital is exposed whether a trade closes or not.
export function sharpe(trades: readonly Closed[], capital: number): number | null {
  const byDay = new Map<string, number>();
  for (const t of trades) byDay.set(deskDay(t.closedAt), (byDay.get(deskDay(t.closedAt)) ?? 0) + t.pnl / capital);
  if (byDay.size < SHARPE_MIN_DAYS || !(capital > 0)) return null;
  const days = [...byDay.keys()].sort();
  const returns: number[] = [];
  for (let day = Date.parse(days[0]!); day <= Date.parse(days.at(-1)!); day += DAY_MS) {
    const key = new Date(day).toISOString().slice(0, 10);
    const weekday = new Date(day).getUTCDay();
    if (byDay.has(key) || (weekday !== 0 && weekday !== 6)) returns.push(byDay.get(key) ?? 0);
  }
  return annualisedSharpe(returns);
}

// The Sharpe ratio of daily returns, annualised; none for a flat series.
function annualisedSharpe(returns: readonly number[]): number | null {
  const average = mean(returns)!;
  const deviation = Math.sqrt(sum(returns.map((v) => (v - average) ** 2)) / (returns.length - 1));
  return deviation > 0 ? (average / deviation) * Math.sqrt(TRADING_DAYS_PER_YEAR) : null;
}

const dailyReturns = (values: readonly number[]) => values.slice(1).map((value, i) => value / values[i]! - 1);

// The Sharpe ratio of a value curve taken close by close (a run's NAV, a backtest's equity); none under SHARPE_MIN_DAYS.
export function curveSharpe(values: readonly number[]): number | null {
  const returns = dailyReturns(values);
  return returns.length >= SHARPE_MIN_DAYS ? annualisedSharpe(returns) : null;
}

// Fewer common closes than this, and a beta says nothing.
const MIN_COMMON_CLOSES = 20;

// A value curve against its benchmark's closes at the same times: the beta (how much of the market it carries), the
// alpha a year in percent (what it made beyond that share of the market) and the correlation of the daily returns.
export function versusBenchmark(values: readonly number[], benchmark: readonly number[]): { beta: number; alphaPct: number; correlation: number } | null {
  if (values.length !== benchmark.length || values.length <= MIN_COMMON_CLOSES) return null;
  const own = dailyReturns(values);
  const market = dailyReturns(benchmark);
  const ownMean = mean(own)!;
  const marketMean = mean(market)!;
  const covariance = sum(own.map((r, i) => (r - ownMean) * (market[i]! - marketMean)));
  const marketVariance = sum(market.map((r) => (r - marketMean) ** 2));
  const ownVariance = sum(own.map((r) => (r - ownMean) ** 2));
  if (!(marketVariance > 0)) return null;
  const beta = covariance / marketVariance;
  return { beta, alphaPct: (ownMean - beta * marketMean) * TRADING_DAYS_PER_YEAR * 100, correlation: ownVariance > 0 ? covariance / Math.sqrt(ownVariance * marketVariance) : 0 };
}

// The symbols by what they returned, best first.
export function bySymbol(trades: readonly Closed[]): SymbolResult[] {
  const results = new Map<string, SymbolResult>();
  for (const t of trades) {
    const result = results.get(t.symbol) ?? { symbol: t.symbol, pnl: 0, trades: 0 };
    results.set(t.symbol, { ...result, pnl: result.pnl + t.pnl, trades: result.trades + 1 });
  }
  return [...results.values()].sort((a, b) => b.pnl - a.pnl);
}

// The trades under each key they carry (a setup, the mistakes tagged), with the statistics of each group, the most
// traded first; a trade with none is in no group.
export function byTag(trades: readonly Closed[], keysOf: (trade: Closed) => readonly string[]): { key: string; stats: Stats }[] {
  const groups = Map.groupBy(trades.flatMap((trade) => keysOf(trade).map((key) => ({ key, trade }))), (each) => each.key);
  return [...groups].map(([key, each]) => ({ key, stats: statsOf(each.map((e) => e.trade)) })).sort((a, b) => b.stats.trades - a.stats.trades);
}

// other: interest, dividends and fees over the days, out of the trades; what the account made is end − start − flows,
// the trades' share of it that less `other`.
export type AccountStats = { start: number; end: number; flows: number; other: number; twr: number; maxDrawdown: number; sharpe: number | null; days: AccountDay[] };

// The history from the account's first day with money in it: IBKR's statements list the days of an account opened but
// not yet funded at 0, and no return runs from nothing.
const funded = (history: readonly AccountDay[]): AccountDay[] => history.slice(Math.max(0, history.findIndex((d) => d.nav > 0)));

// The account over the days from `from` on, from its value at each close: the time-weighted return, which leaves the
// deposits and withdrawals out, its deepest fall from a peak, and the Sharpe ratio of its daily returns.
export function accountStats(history: readonly AccountDay[], from: string | null): AccountStats | null {
  const days = funded(history).filter((d) => from === null || d.day >= from);
  if (days.length < 2 || !(days[0]!.nav > 0)) return null;
  // Over the whole history, from a day at 0 before the first money: the account starts empty and its first deposit
  // counts among the deposits, as the trader reads it. The returns run from the first day with money either way.
  const opening = from === null && history.length > days.length;
  const returns = days.slice(1).map((d, i) => (d.nav - d.flows) / days[i]!.nav - 1);
  // The index of the account, 1 at the start, each day's return compounded.
  const index: number[] = [1];
  for (const r of returns) index.push(index.at(-1)! * (1 + r));
  const maxDrawdown = maxDrawdownOf(index);
  return {
    start: opening ? 0 : days[0]!.nav,
    end: days.at(-1)!.nav,
    flows: sum((opening ? days : days.slice(1)).map((d) => d.flows)),
    other: sum((opening ? days : days.slice(1)).map((d) => d.other)),
    twr: index.at(-1)! - 1,
    maxDrawdown,
    sharpe: returns.length >= SHARPE_MIN_DAYS ? annualisedSharpe(returns) : null,
    days,
  };
}

// A fiscal year of the account, the calendar year in France: from its value at the last close before it (the first
// close of the history, for the year the history starts in) to its last close in it. `from` and `to` are those closes.
export type YearReturn = {
  year: number;
  from: string;
  to: string;
  start: number;
  end: number;
  // Deposits less withdrawals; each on its own, a withdrawal negative.
  flows: number;
  deposits: number;
  withdrawals: number;
  // What the account made, the deposits and withdrawals taken out; `other` is the part that is not the trades:
  // interest on the margin loan, dividends, the broker's fees.
  gain: number;
  other: number;
  // The gain over the capital put in: the start value and the net deposits.
  simple: number | null;
  // The daily returns chained, deposits left out: what the trading made of each euro, however many were in.
  twr: number;
  // The rate that makes the start value and the deposits grow into the end value and the withdrawals: each euro
  // weighed by its time in the account. Over the year's days, not annualised.
  irr: number | null;
};

export function yearlyReturns(all: readonly AccountDay[]): YearReturn[] {
  const history = funded(all);
  // The last day at 0 before the first money, when the history has one: the opening year then starts at 0 and counts
  // the first deposit among its deposits, as the trader reads it. The returns still run from the first day with money.
  const empty = all.slice(0, all.length - history.length).at(-1);
  const years = [...new Set(history.map((d) => Number(d.day.slice(0, 4))))];
  return years.flatMap((year) => {
    const inYear = history.filter((d) => d.day.startsWith(`${year}-`));
    const before = history.filter((d) => d.day < `${year}-`).at(-1) ?? empty;
    const days = before ? [before, ...inYear] : inYear;
    const stats = accountStats(days, null);
    if (!stats) return [];
    const start = days[0]!.nav;
    const moves = days.slice(1).map((d) => d.flows);
    const flows = sum(moves);
    const gain = stats.end - start - flows;
    const engaged = start + flows;
    return [
      {
        year,
        from: days[0]!.day,
        to: days.at(-1)!.day,
        start,
        end: stats.end,
        flows,
        deposits: sum(moves.filter((f) => f > 0)),
        withdrawals: sum(moves.filter((f) => f < 0)),
        gain,
        other: sum(days.slice(1).map((d) => d.other)),
        simple: engaged > 0 ? gain / engaged : null,
        twr: stats.twr,
        irr: periodIrr(days),
      },
    ];
  });
}

const IRR_STEPS = 200;
// The growth of the whole period searched between these factors: from losing almost all to a hundredfold.
const IRR_BOUNDS = { low: 1e-4, high: 100 };

// The money-weighted return over the days: the growth g of the period such that the start value and each deposit,
// grown by g to the power of the share of the period left, give the end value and the withdrawals. Bisection on g;
// none when no g balances them.
function periodIrr(days: readonly AccountDay[]): number | null {
  const first = Date.parse(days[0]!.day);
  const span = Date.parse(days.at(-1)!.day) - first;
  if (!(span > 0)) return null;
  // What the investor puts in, negative, and takes out, positive, at its share of the period.
  const flows = [
    { at: 0, amount: -days[0]!.nav },
    ...days.slice(1).map((d) => ({ at: (Date.parse(d.day) - first) / span, amount: -d.flows })),
    { at: 1, amount: days.at(-1)!.nav },
  ];
  const value = (g: number) => sum(flows.map((f) => f.amount * g ** (1 - f.at)));
  let low = IRR_BOUNDS.low;
  let high = IRR_BOUNDS.high;
  if (Math.sign(value(low)) === Math.sign(value(high))) return null;
  for (let step = 0; step < IRR_STEPS; step++) {
    const middle = Math.sqrt(low * high);
    if (Math.sign(value(middle)) === Math.sign(value(low))) low = middle;
    else high = middle;
  }
  return Math.sqrt(low * high) - 1;
}

// The Sharpe ratio the view shows: the account's day by day when the Flex statements give it, else the trades' on the
// current capital; or why there is none.
export type SharpeShown = { value: number; base: 'account' | 'capital' } | { missing: 'days' | 'capital' | 'flat' };

// Everything the Performance view shows of the trades, for a period and a stock (all of them for '').
export function performanceOf(trades: readonly TradeSummary[], history: readonly AccountDay[] | null, options: { window: Window; symbol: string; capital: number | null; now: number }) {
  const { window, symbol, capital, now } = options;
  const closed = closedTrades(trades);
  const days = WINDOW_DAYS[window];
  const { current, previous } = splitWindow(closed.filter((t) => !symbol || t.symbol === symbol), days, now);
  // Account-wide: left out when one stock is picked.
  const account = !symbol && history ? accountStats(history, days === null ? null : deskDay(now - days * DAY_MS)) : null;
  const tradesSharpe = capital !== null ? sharpe(current, capital) : null;
  const ratio: SharpeShown =
    account?.sharpe != null
      ? { value: account.sharpe, base: 'account' }
      : tradesSharpe !== null
        ? { value: tradesSharpe, base: 'capital' }
        : { missing: capital === null ? 'capital' : new Set(current.map((t) => deskDay(t.closedAt))).size < SHARPE_MIN_DAYS ? 'days' : 'flat' };
  return {
    symbols: [...new Set(closed.map((t) => t.symbol))].sort(),
    stats: statsOf(current),
    before: previous.length >= MIN_BASELINE ? statsOf(previous) : null,
    account,
    ratio,
    ranked: bySymbol(current),
    setups: byTag(current, (t) => (t.setup ? [t.setup] : [])),
    mistakes: byTag(current, (t) => t.mistakes),
  };
}

// The deepest fall from a peak over a series of values (a NAV, an index), as a share of the peak: 0.12 for 12 %.
export function maxDrawdownOf(values: readonly number[]): number {
  let peak = 0;
  let deepest = 0;
  for (const value of values) {
    peak = Math.max(peak, value);
    if (peak > 0) deepest = Math.max(deepest, 1 - value / peak);
  }
  return deepest;
}
