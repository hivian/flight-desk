import { z } from 'zod';
import { LAB_DEFAULTS, type BacktestResult, type LabOrder } from '../../../shared/lab.ts';
import { curveSharpe, maxDrawdownOf, statsOf, versusBenchmark, type Closed } from '../../../shared/performance.ts';
import { fxRate, roundToTick } from '../../../shared/risk.ts';
import { Side, Ticker, type Bar, type Currency, type FxRates, type LimitConfig } from '../../../shared/schemas.ts';
import { addDays, deskDay } from '../../../shared/time.ts';
import { commissionOf, fillsOnBar } from './ledger.ts';
import { checkKinds, evaluator, kindOf, parseExpr, type Expr } from './rule-expr.ts';

// A backtest: a setup written as rules, played mechanically on every stock of the run from the history's start to the
// run's clock, with the run's execution (the ledger's fills, fees and slippage) and its limits (risk, size, cash, the
// risk open at once, the sector, the liquidity floor, no entry before a report). Hundreds of trades where the run's
// turns give a few: the research a fund does before a rule trades.

const ExprText = z.string().trim().min(1).max(600);
export const BacktestInput = z.object({
  name: z.string().trim().min(1).max(40).describe('The setup tested, named as in your strategy: the backtests group by it.'),
  hypothesis: z.string().trim().min(10).max(600).describe('What you expect and why, written before the test: the result is read against it, not the other way round.'),
  side: Side.default('LONG'),
  entry: ExprText.describe('The signal, a condition at the close of a bar: the entry follows from the next bar.'),
  order: z.enum(['next_open', 'stop']).default('next_open').describe('next_open: at the market at the next open. stop: a stop past the signal bar (its high and a tick for a long, its low for a short), waiting valid_bars bars.'),
  valid_bars: z.number().int().min(1).max(10).default(3),
  stop: ExprText.describe('The stop price, a number at the signal bar, such as `close - 2 * ATR(14)` or `LOWEST(10)`.'),
  target_r: z.number().positive().max(20).optional().describe('The target in R from the entry; left out, the trade ends by its stop, its exit or its time.'),
  exit: ExprText.optional().describe('A condition at a close that ends the trade at the next open, such as `close < SMA(50)`.'),
  trail: ExprText.optional().describe('A trailing stop, a price at each close: the stop moves to it when tighter, never back.'),
  max_bars: z.number().int().min(1).max(500).optional().describe('The most bars a trade is held: out at the next open after.'),
  rank: ExprText.optional().describe('When more stocks signal than there are slots, the highest value of this number goes first, such as `ROC(126)`.'),
  risk_pct: z.number().positive().max(10).default(1).describe("The risk per trade in percent of the equity, within the run's limit."),
  max_positions: z.number().int().min(1).max(20).default(5),
  symbols: z.array(Ticker).min(1).max(45).optional().describe("A part of the run's stocks; all of them by default."),
  from: z.iso.date().optional().describe("The first day tested, in the run's calendar; the history's start by default."),
});
export type BacktestInput = z.output<typeof BacktestInput>;

type BacktestStock = { symbol: string; currency: Currency; minTick: number; sector: string | null; bars: Bar[]; reports: string[] };
export type BacktestData = {
  stocks: BacktestStock[];
  benchmark: Bar[];
  from: number;
  to: number;
  capital: number;
  fxToBase: FxRates;
  limits: LimitConfig;
  // The liquidity floor on these bars' volume (minDollarVolumeOf their source).
  minDollarVolume: number;
};
type BacktestTrade = { symbol: string; side: 'LONG' | 'SHORT'; opened: string; closed: string; entry: number; exit: number; r: number | null; how: 'stop' | 'target' | 'exit' | 'time' | 'end' };
type BacktestOutcome = { kind: 'refused'; reason: string } | { kind: 'ok'; result: BacktestResult; trades: BacktestTrade[] };

type Rules = { entry: Expr; stop: Expr; exit: Expr | null; trail: Expr | null; rank: Expr | null };

function parseRules(input: BacktestInput): Rules | string {
  const parts: [string, string | undefined, 'bool' | 'num'][] = [
    ['entry', input.entry, 'bool'],
    ['stop', input.stop, 'num'],
    ['exit', input.exit, 'bool'],
    ['trail', input.trail, 'num'],
    ['rank', input.rank, 'num'],
  ];
  const parsed: Record<string, Expr | null> = {};
  for (const [name, text, kind] of parts) {
    if (text === undefined) {
      parsed[name] = null;
      continue;
    }
    try {
      const expr = parseExpr(text);
      checkKinds(expr);
      if (kindOf(expr) !== kind) return `${name} : ${kind === 'bool' ? 'une condition est attendue (une comparaison).' : 'un nombre est attendu, pas une condition.'}`;
      parsed[name] = expr;
    } catch (failure) {
      return `${name} : ${failure instanceof Error ? failure.message : String(failure)}`;
    }
  }
  return { entry: parsed.entry!, stop: parsed.stop!, exit: parsed.exit ?? null, trail: parsed.trail ?? null, rank: parsed.rank ?? null };
}

type Open = { bracket: string; symbol: string; currency: Currency; qty: number; entry: number; initialStop: number; openedAt: number; bars: number; commissions: number };
type Waiting = { bracket: string; placedAt: number; bars: number };

const round = (value: number, digits = 2) => Math.round(value * 10 ** digits) / 10 ** digits;

export function runBacktest(input: BacktestInput, data: BacktestData): BacktestOutcome {
  const refused = (reason: string): BacktestOutcome => ({ kind: 'refused', reason });
  const rules = parseRules(input);
  if (typeof rules === 'string') return refused(rules);
  const riskLimit = data.limits.limits.TRADE_RISK_PCT;
  if (input.risk_pct > riskLimit) return refused(`risk_pct ${input.risk_pct} au-delà de la limite du run (${riskLimit} %).`);
  const sessions = data.benchmark.filter((bar) => bar.time >= data.from && bar.time <= data.to);
  if (sessions.length < 2) return refused('Pas assez de séances entre le premier jour et l’horloge.');
  const long = input.side === 'LONG';
  const stocks = data.stocks.filter((stock) => stock.bars.length > 0);
  const books = new Map(
    stocks.map((stock) => {
      const index = new Map(stock.bars.map((bar, i) => [bar.time, i]));
      return [stock.symbol, { stock, index, read: evaluator(stock.bars, data.benchmark) }];
    }),
  );

  let cash = data.capital;
  let orders: LabOrder[] = [];
  const open = new Map<string, Open>();
  const waiting = new Map<string, Waiting>();
  const positionQty = new Map<string, number>();
  const closed: (Closed & { how: BacktestTrade['how'] })[] = [];
  const navs: number[] = [];
  const benchCloses: number[] = [];
  const sessionYears: string[] = [];
  let exposed = 0;
  let signals = 0;
  let seq = 0;

  const fx = (currency: Currency) => fxRate(data.fxToBase, currency);
  const lastClose = (symbol: string, time: number): number | null => {
    const book = books.get(symbol)!;
    let i = book.index.get(time);
    if (i === undefined) {
      // A session the stock did not trade: its last close before.
      i = book.stock.bars.findLastIndex((bar) => bar.time <= time);
      if (i < 0) return null;
    }
    return book.stock.bars[i]!.close;
  };
  const closeTrade = (trade: Open, exit: number, at: number, commission: number, how: BacktestTrade['how']) => {
    const sign = long ? 1 : -1;
    const commissions = trade.commissions + commission;
    const pnl = sign * (exit - trade.entry) * trade.qty * fx(trade.currency) - commissions;
    const risk = Math.abs(trade.entry - trade.initialStop) * trade.qty * fx(trade.currency);
    closed.push({
      id: trade.bracket, symbol: trade.symbol, currency: trade.currency, side: input.side, openedAt: trade.openedAt, closedAt: at, qty: trade.qty,
      entryPrice: trade.entry, exitPrice: exit, pnl, commissions, r: risk > 0 ? pnl / risk : null, decision: null, review: null, how,
    } as unknown as Closed & { how: BacktestTrade['how'] });
    open.delete(trade.bracket);
  };
  const navAt = (time: number) => cash + [...positionQty].reduce((sum, [symbol, qty]) => sum + qty * (lastClose(symbol, time) ?? 0) * fx(books.get(symbol)!.stock.currency), 0);
  // The risk open now: waiting entries to their stops, positions from the close to their stops.
  const openRiskAt = (time: number) => {
    let risk = 0;
    for (const order of orders) {
      if (order.role !== 'stop') continue;
      const entry = orders.find((o) => o.bracket === order.bracket && o.role === 'entry');
      const trade = open.get(order.bracket);
      const from = entry ? (entry.price ?? lastClose(order.symbol, time) ?? order.price!) : trade ? (lastClose(order.symbol, time) ?? trade.entry) : null;
      if (from === null) continue;
      risk += order.qty * Math.max(0, long ? from - order.price! : order.price! - from) * fx(order.currency);
    }
    return risk;
  };
  const busy = (symbol: string) => (positionQty.get(symbol) ?? 0) !== 0 || orders.some((o) => o.symbol === symbol && o.role === 'entry');
  const exitAtMarket = (trade: Open, time: number) => {
    orders = orders.filter((o) => o.bracket !== trade.bracket);
    orders.push({ id: `${trade.bracket}-out`, symbol: trade.symbol, currency: trade.currency, side: input.side, role: 'target', orderType: 'MKT', price: null, qty: trade.qty, bracket: trade.bracket, status: 'working', placedAt: time, filledAt: null, decision: null });
  };
  const exitReasons = new Map<string, BacktestTrade['how']>();

  for (const session of sessions) {
    const time = session.time;
    // The bar fills what waits: entries, then stops and targets, by the ledger's rules.
    for (const symbol of new Set(orders.map((o) => o.symbol))) {
      const book = books.get(symbol)!;
      const i = book.index.get(time);
      if (i === undefined) continue;
      const bar = book.stock.bars[i]!;
      const mine = orders.filter((o) => o.symbol === symbol);
      const outcome = fillsOnBar(mine, bar, book.stock.minTick);
      orders = [...orders.filter((o) => o.symbol !== symbol), ...outcome.working];
      for (const { order, price, action } of outcome.fills) {
        const commission = commissionOf(order.qty, price) * fx(order.currency);
        const signed = action === 'BUY' ? order.qty : -order.qty;
        cash -= signed * price * fx(order.currency) + commission;
        positionQty.set(symbol, (positionQty.get(symbol) ?? 0) + signed);
        if (positionQty.get(symbol) === 0) positionQty.delete(symbol);
        if (order.role === 'entry') {
          const stop = mine.find((o) => o.bracket === order.bracket && o.role === 'stop')!.price!;
          open.set(order.bracket, { bracket: order.bracket, symbol, currency: order.currency, qty: order.qty, entry: price, initialStop: stop, openedAt: time, bars: 0, commissions: commission });
          waiting.delete(order.bracket);
        } else {
          const trade = open.get(order.bracket);
          if (trade) closeTrade(trade, price, time, commission, exitReasons.get(order.bracket) ?? (order.role === 'stop' ? 'stop' : 'target'));
          orders = orders.filter((o) => o.bracket !== order.bracket);
        }
      }
    }
    // Entries that waited their valid_bars bars unfilled go, with their legs.
    for (const [bracket, wait] of waiting) {
      wait.bars++;
      if (wait.bars >= input.valid_bars) {
        orders = orders.filter((o) => o.bracket !== bracket);
        waiting.delete(bracket);
      }
    }
    // At the close: the trades' exits and trailing stops, then the new signals.
    for (const trade of open.values()) {
      const book = books.get(trade.symbol)!;
      const i = book.index.get(time);
      if (i === undefined) continue;
      trade.bars++;
      if (orders.some((o) => o.bracket === trade.bracket && o.orderType === 'MKT')) continue;
      const timeUp = input.max_bars !== undefined && trade.bars >= input.max_bars;
      if (timeUp || (rules.exit && book.read.condition(rules.exit, i))) {
        exitReasons.set(trade.bracket, timeUp ? 'time' : 'exit');
        exitAtMarket(trade, time);
        continue;
      }
      if (rules.trail) {
        const level = book.read.number(rules.trail, i);
        const stop = orders.find((o) => o.bracket === trade.bracket && o.role === 'stop');
        const close = book.stock.bars[i]!.close;
        if (stop && level !== null && (long ? level > stop.price! && level < close : level < stop.price! && level > close)) stop.price = roundToTick(level, book.stock.minTick);
      }
    }
    const nav = navAt(time);
    const day = deskDay(time);
    const candidates: { stock: BacktestStock; i: number; rank: number }[] = [];
    for (const { stock, index, read } of books.values()) {
      const i = index.get(time);
      if (i === undefined || busy(stock.symbol) || !read.condition(rules.entry, i)) continue;
      signals++;
      const recent = stock.bars.slice(Math.max(0, i - LAB_DEFAULTS.liquidityBars + 1), i + 1);
      const dollarVolume = recent.reduce((sum, bar) => sum + bar.close * bar.volume, 0) / recent.length;
      if (dollarVolume < data.minDollarVolume) continue;
      const horizon = addDays(day, LAB_DEFAULTS.earningsBlackoutDays);
      if (stock.reports.some((report) => report > day && report <= horizon)) continue;
      candidates.push({ stock, i, rank: rules.rank ? (read.number(rules.rank, i) ?? Number.NEGATIVE_INFINITY) : 0 });
    }
    candidates.sort((a, b) => b.rank - a.rank);
    let entriesToday = 0;
    for (const { stock, i } of candidates) {
      if (open.size + waiting.size >= input.max_positions || entriesToday >= data.limits.limits.TRADES_PER_DAY) break;
      if (stock.sector !== null) {
        const taken = new Set([...positionQty.keys(), ...orders.filter((o) => o.role === 'entry').map((o) => o.symbol)].filter((s) => books.get(s)!.stock.sector === stock.sector));
        if (taken.size >= LAB_DEFAULTS.maxPerSector) continue;
      }
      const read = books.get(stock.symbol)!.read;
      const bar = stock.bars[i]!;
      const stop = read.number(rules.stop, i);
      if (stop === null || !(stop > 0)) continue;
      const tick = stock.minTick;
      const entry = input.order === 'stop' ? (long ? bar.high + tick : bar.low - tick) : bar.close;
      const perShare = long ? entry - stop : stop - entry;
      if (!(perShare > 0)) continue;
      const rate = fx(stock.currency);
      const reserved = orders.filter((o) => o.role === 'entry').reduce((sum, o) => sum + o.qty * (o.price ?? lastClose(o.symbol, time) ?? 0) * fx(o.currency), 0);
      const qty = Math.floor(
        Math.min(((input.risk_pct / 100) * nav) / (perShare * rate), ((data.limits.limits.POSITION_PCT / 100) * nav) / (entry * rate), Math.max(0, cash - reserved) / (entry * rate)),
      );
      if (qty < 1) continue;
      if (((openRiskAt(time) + qty * perShare * rate) / nav) * 100 > LAB_DEFAULTS.maxOpenRiskPct) continue;
      const bracket = `b${++seq}`;
      const leg = (role: LabOrder['role'], orderType: LabOrder['orderType'], price: number | null): LabOrder => ({ id: `${bracket}-${role}`, symbol: stock.symbol, currency: stock.currency, side: input.side, role, orderType, price, qty, bracket, status: 'working', placedAt: time, filledAt: null, decision: null });
      orders.push(leg('entry', input.order === 'stop' ? 'STP' : 'MKT', input.order === 'stop' ? roundToTick(entry, tick) : null));
      orders.push(leg('stop', 'STP', roundToTick(stop, tick)));
      if (input.target_r !== undefined) orders.push(leg('target', 'LMT', roundToTick(long ? entry + input.target_r * perShare : entry - input.target_r * perShare, tick)));
      waiting.set(bracket, { bracket, placedAt: time, bars: 0 });
      entriesToday++;
    }
    navs.push(navAt(time));
    benchCloses.push(session.close);
    sessionYears.push(day.slice(0, 4));
    if (positionQty.size > 0) exposed++;
  }

  // The trades still open at the end are closed at the last close, to be counted.
  const last = sessions.at(-1)!.time;
  for (const trade of open.values()) closeTrade(trade, lastClose(trade.symbol, last) ?? trade.entry, last, 0, 'end');

  const trades = closed.toSorted((a, b) => a.closedAt - b.closedAt);
  const stats = statsOf(trades);
  const versus = versusBenchmark(navs, benchCloses);
  const years = [...new Set(sessionYears)];
  const byYear = years.map((year) => {
    const first = sessionYears.indexOf(year);
    const lastIndex = sessionYears.lastIndexOf(year);
    const before = first === 0 ? data.capital : navs[first - 1]!;
    const yearTrades = trades.filter((trade) => deskDay(trade.closedAt).startsWith(year));
    const rs = yearTrades.flatMap((trade) => (trade.r === null ? [] : [trade.r]));
    return { year, trades: yearTrades.length, totalR: rs.length ? round(rs.reduce((a, b) => a + b, 0)) : null, returnPct: round((navs[lastIndex]! / before - 1) * 100, 1) };
  });
  const result: BacktestResult = {
    from: sessions[0]!.time,
    to: last,
    symbols: stocks.length,
    signals,
    trades: stats.trades,
    winRate: stats.winRate === null ? null : round(stats.winRate * 100, 1),
    expectancyR: stats.expectancyR === null ? null : round(stats.expectancyR),
    profitFactor: stats.profitFactor === null ? null : round(stats.profitFactor),
    totalR: stats.totalR === null ? null : round(stats.totalR),
    returnPct: round((navs.at(-1)! / data.capital - 1) * 100, 1),
    maxDrawdownPct: round(maxDrawdownOf(navs) * 100, 1),
    sharpe: (() => {
      const value = curveSharpe(navs);
      return value === null ? null : round(value);
    })(),
    exposurePct: round((exposed / sessions.length) * 100, 1),
    benchmarkReturnPct: round((benchCloses.at(-1)! / benchCloses[0]! - 1) * 100, 1),
    beta: versus ? round(versus.beta) : null,
    alphaPct: versus ? round(versus.alphaPct, 1) : null,
    byYear,
  };
  return {
    kind: 'ok',
    result,
    trades: trades.map((trade) => ({ symbol: trade.symbol, side: input.side, opened: deskDay(trade.openedAt), closed: deskDay(trade.closedAt), entry: trade.entryPrice!, exit: trade.exitPrice!, r: trade.r === null ? null : round(trade.r), how: trade.how })),
  };
}
