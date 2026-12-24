import { randomUUID } from 'node:crypto';
import { formatQuote } from '../../shared/format.ts';
import { OrderRequest } from '../../shared/schemas.ts';
import { addDays, DAY_MS, HOUR_MS, deskDay, deskMonday, deskTime } from '../../shared/time.ts';
import { generatedBars, tickOf } from '../../engine/src/testing/generated-market.ts';
import { LAB_UNIVERSE as LAB_STOCKS } from '../../shared/lab-universe.ts';
import { createAnalysisStore } from '../../engine/src/analysis/analysis-store.ts';
import { outcomeOf } from '../../shared/analysis-record.ts';
import { createLabStore } from '../../engine/src/lab/lab-store.ts';
import { DEFAULT_LIMIT_CONFIG } from '../../shared/risk.ts';
import { averageTrueRange } from '../../shared/indicator-math.ts';
import type { LabOrder } from '../../shared/lab.ts';
import type { Bar, OpenPosition, WatchItem } from '../../shared/schemas.ts';
import type { SingleOrder } from '../../engine/src/broker/gateway.ts';
import { createCoachingStore } from '../../engine/src/coaching/coaching-store.ts';
import { openDatabase } from '../../engine/src/db/database.ts';
import { canonicalOrder, createDecisionStore } from '../../engine/src/trading/decision-store.ts';
import { createExecutionStore } from '../../engine/src/trades/execution-store.ts';
import { createTradeTagStore } from '../../engine/src/trades/trade-tags.ts';

const DAY = DAY_MS;
const HOUR = HOUR_MS;
// Each trade sized on this risk to its stop, in dollars, as the ticket sizes from the risk chosen.
const RISK_USD = 120;
const COMMISSION = 2;

// The Simulation's first list in the demo: US stocks, the only ones it prices.
export const SHOWCASE_LIST: WatchItem[] = ['AAPL', 'NVDA', 'MSFT', 'TSLA', 'AMZN', 'META', 'GOOGL'].map((symbol) => ({ symbol, currency: 'USD', primaryExchange: 'NASDAQ' }));
// The positions held as the demo opens, a short among them, and the stop the trader placed on each.
export const SHOWCASE_POSITIONS: Pick<OpenPosition, 'symbol' | 'qty' | 'avgCost'>[] = [
  { symbol: 'AAPL', qty: 20, avgCost: 182.1 },
  { symbol: 'NVDA', qty: 40, avgCost: 112.4 },
  { symbol: 'TSLA', qty: -10, avgCost: 251.3 },
];
export const SHOWCASE_STOPS: Omit<SingleOrder, 'ref'>[] = [
  { symbol: 'AAPL', action: 'SELL', orderType: 'STP', price: 176, qty: 20 },
  { symbol: 'NVDA', action: 'SELL', orderType: 'STP', price: 106, qty: 40 },
  { symbol: 'TSLA', action: 'BUY', orderType: 'STP', price: 262, qty: 10 },
];

// The demo's closed trades, all in the week before the one the demo is shot in, so that its review has a full week
// with Hermes' note; the positions come after them.
const TRADES = [
  { symbol: 'MSFT', entry: 405, stop: 398, target: 419, exit: 418, day: 0, setup: 'support', verdict: 'plan_followed', reasons: 'Entered on the return to the 405 support as planned, exited at the target. The invalidation (a close under 398) was never near.' },
  { symbol: 'GOOGL', entry: 168.4, stop: 165.9, target: 173.4, exit: 166.6, day: 0, setup: 'pullback', mistakes: ['early-exit'], verdict: 'early_exit', reasons: 'Exited at 166.60 while the invalidation (a close under 165.90) was not reached. The thesis still held: the exit followed fear, not the plan.' },
  { symbol: 'AAPL', entry: 182, stop: 179, target: 188, exit: 178.9, day: 1, setup: 'breakout', verdict: 'wrong_thesis', reasons: 'The expected breakout did not come, the stop worked at its planned level. A loss of 1 R, as planned.' },
  { symbol: 'NVDA', entry: 117.09, stop: 114, target: 121, exit: 114.2, day: 1, setup: 'reversal', mistakes: ['fomo'], verdict: null, reasons: null },
  { symbol: 'TSLA', entry: 250, stop: 242, target: 266, exit: 266, day: 2, setup: 'breakout', verdict: null, reasons: null },
  { symbol: 'META', entry: 590, stop: 578, target: 614, exit: 579, day: 3, setup: 'reversal', mistakes: ['early-entry'], verdict: null, reasons: null },
  // Its invalidation above its stop: a close under 207 said the idea was wrong before the stop was reached.
  { symbol: 'AMZN', entry: 210, stop: 205, invalidation: 207, target: 220, exit: 218, day: 4, setup: 'support', mistakes: ['off-plan'], verdict: 'lucky_win', reasons: 'The invalidation (a close under 207) was crossed on Tuesday without an exit; the stock then recovered. A gain made despite the plan.' },
] as const;

// The weeks before, a few trades each with no verdict: enough history for the calendar and the curve.
const HISTORY_WEEKS = 4;
const HISTORY_DAYS = [0, 2, 3];
const HISTORY_STOCKS: Record<string, number> = { MSFT: 405, AAPL: 176.5, GOOGL: 164.2, TSLA: 231, QQQ: 506, NVDA: 108.6, META: 566, AMZN: 196.4, SPY: 588 };
// Results in R, in turn: wins larger than losses, as a desk that keeps its stops would show.
const HISTORY_R = [1.5, -1, 0.6, -1, 2.1, -0.5, 1.2, -1, 0.8, 2.4, -1, 0.3];
const HISTORY_P = [0.55, 0.6, 0.65, 0.7];
// Their setups in turn (ids of shared/journal-tags.ts' default list), and the mistakes tagged on a few losers.
const HISTORY_SETUPS = ['pullback', 'breakout', 'support', 'reversal'];
const HISTORY_MISTAKES: Record<number, string[]> = { 1: ['early-entry'], 3: ['oversize'], 7: ['fomo'] };
const STOP_SHARE = 0.015;
const TARGET_SHARE = 0.03;
const round = (value: number) => Math.round(value * 100) / 100;

function history(monday: number) {
  const symbols = Object.keys(HISTORY_STOCKS);
  return Array.from({ length: HISTORY_WEEKS * HISTORY_DAYS.length }, (_, i) => {
    const symbol = symbols[i % symbols.length]!;
    const entry = HISTORY_STOCKS[symbol]!;
    const stop = round(entry * (1 - STOP_SHARE));
    const r = HISTORY_R[i % HISTORY_R.length]!;
    const week = HISTORY_WEEKS - Math.floor(i / HISTORY_DAYS.length);
    return {
      symbol,
      p: HISTORY_P[i % HISTORY_P.length]!,
      entry,
      stop,
      target: round(entry * (1 + TARGET_SHARE)),
      exit: round(entry + r * (entry - stop)),
      at: monday - week * 7 * DAY + HISTORY_DAYS[i % HISTORY_DAYS.length]! * DAY,
      setup: HISTORY_SETUPS[i % HISTORY_SETUPS.length]!,
      mistakes: HISTORY_MISTAKES[i] ?? [],
      verdict: null,
      reasons: null,
    };
  });
}

// How many months back the calendar goes to show the reviewed week's month, in the desk's zone as the calendar counts.
export function monthsBackToSeededWeek(now = Date.now()): number {
  const months = (day: string) => Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7));
  return months(deskDay(now)) - months(addDays(deskDay(lastMonday(now)), 3));
}

const WEEKLY_NOTE =
  'A week of 7 trades, 3 on plan.\n\nYour weak point is still the exit: GOOGL left before its invalidation, AMZN kept past it. The two mistakes go in opposite directions, which shows the rule is not a reflex yet.\n\nFor next week: write the invalidation as a price in the ticket, and exit only there or at the target.';

// Hermes' other notes of that week, one per section of the journal: the daily signal, a stock's dossier, the
// observation month's review, a conversation at the desk. Hours from the week's Monday.
const NOTES = [
  { kind: 'review', hours: 9, symbol: null, body: 'Review of the observation period, November 3 to December 3\n\n42 orders sent, 9 over a limit: 6 times the trades of the day, 3 times the risk per trade. Every breach came on an afternoon that followed a loss.\n\nLimits I would set: risk per trade 0.75%, daily loss 2%, 4 trades a day.' },
  { kind: 'signal', hours: 3 * 24 + 8, symbol: 'NVDA', body: 'Daily signal: NVDA — volume at 2.6 times its 20-session average, with no news, on a three-month high.\n\nMy read (medium confidence): institutions buying ahead of earnings. Watch: a close under 114 within two weeks would prove it wrong.' },
  { kind: 'note', hours: 6 * 24 + 18, symbol: 'MSFT', body: 'MSFT — no position; the trade of the week, bought on Monday at the 405 support and sold at the target. The stock holds above its 50-session average; the next resistance is near 430.' },
  { kind: 'note', hours: 6 * 24 + 18, symbol: 'AMZN', body: 'AMZN — no position; a winner despite an invalidation crossed on Tuesday. The stock is back at 218, but the gain comes from the market, not from the plan.' },
  { kind: 'conversation', hours: 5 * 24 + 11, symbol: 'MSFT', body: 'MSFT, 1D: bullish as long as 398 holds. We wait for a close above 419 before calling the trend back.' },
] as const;

// Monday at midnight, in the desk's zone, of the week before the one of `now`: the week the engine's review names.
const lastMonday = (now: number): number => deskTime(addDays(deskMonday(now), -7));

export function seedDemo(dbPath: string, now = Date.now()): void {
  const db = openDatabase(dbPath);
  const store = createDecisionStore(db);
  const executions = createExecutionStore(db);
  const coaching = createCoachingStore(db);
  const tags = createTradeTagStore(db);
  const monday = lastMonday(now);
  const trades = [...history(monday), ...TRADES.map((t) => ({ ...t, at: monday + t.day * DAY }))];
  for (const t of trades) {
    const id = randomUUID();
    const opened = t.at + 10 * HOUR;
    const closed = opened + 5 * HOUR;
    const currency = 'USD';
    const fx = 1;
    const qty = Math.max(1, Math.round(RISK_USD / (t.entry - t.stop)));
    const price = formatQuote;
    const invalidation = 'invalidation' in t ? t.invalidation : t.stop;
    // Read as the engine reads a request: a seed the engine would refuse fails here.
    const request = OrderRequest.parse({
      clientOrderId: id,
      mode: 'paper',
      symbol: t.symbol,
      side: 'LONG',
      orderType: 'LMT',
      entry: t.entry,
      stop: t.stop,
      target: t.target,
      qty,
      decision: { thesis: `Bounce off ${price(t.entry)}, volume rising`, invalidation: `Close under ${price(invalidation)}` },
      acknowledgedBreaches: [],
    });
    // Kept as the engine keeps a sent order.
    store.insert({ clientOrderId: id, request: canonicalOrder(request), checks: [], mode: 'paper', submittedAt: opened });
    const fill = (side: 'BUY' | 'SELL', at: number, price: number) =>
      ({ execId: `${t.symbol}-${side}-${at}`, permId: at % 1e6, orderRef: id, symbol: t.symbol, currency, side, qty, price, executedAt: at, fxToBase: fx, commission: COMMISSION }) as const;
    const buy = fill('BUY', opened, t.entry);
    executions.record([buy, fill('SELL', closed, t.exit)]);
    // Tagged as the trader tags a closed trade in Trades.
    tags.set(buy.execId, { setup: t.setup, mistakes: 'mistakes' in t ? [...t.mistakes] : [] }, closed + HOUR);
    // A trade is named by its first fill.
    if (t.verdict) coaching.recordReview(buy.execId, t.verdict, t.reasons!, closed + HOUR);
  }
  // The fills that opened the positions, at their average cost, after every closed trade on the same stock: the
  // Simulation rebuilds its positions and cash from them. No decision: the demo's open trades have no thesis.
  SHOWCASE_POSITIONS.forEach(({ symbol, qty, avgCost }, i) => {
    const at = monday + 4 * DAY + 16 * HOUR + i * 10 * 60_000;
    const side = qty > 0 ? 'BUY' : 'SELL';
    executions.record([{ execId: `${symbol}-${side}-${at}`, permId: at % 1e6, orderRef: null, symbol, currency: 'USD', side, qty: Math.abs(qty), price: avgCost, executedAt: at, fxToBase: 1, commission: COMMISSION }]);
  });
  // Hermes' weekly note, written on the Sunday evening of that week.
  coaching.recordNote('weekly', WEEKLY_NOTE, monday + 6 * DAY + 20 * HOUR);
  for (const note of NOTES) coaching.recordNote(note.kind, note.body, monday + note.hours * HOUR, note.symbol);
  db.close();
}

// The lab's demo: six US stocks of the generated market's history, and a run where Hermes traded his rules over the
// last months, its strategy revised once, its notes and its last turns. Nothing of it reaches the account's DB.
const LAB_SYMBOLS = ['AAPL', 'NVDA', 'MSFT', 'TSLA', 'AMZN', 'META'];
export const LAB_RUN_NAME = 'Research 2022';
const LAB_HOLDOUT_NAME = 'Holdout 2023';
// The lab's history stops mid-2023: the research run plays up to the holdout's eve, its holdout the half-year after.
const LAB_HISTORY_END = deskTime('2023-06-30');
const LAB_HOLDOUT_FROM = deskTime('2023-01-01');
const LAB_CAPITAL = 10_000;
const LAB_COMMISSION = 1;
// Hermes reads two setups at each daily close and orders for the next session: a buy stop at the bar's high, the stop
// 1.5 ATR(14) under it, the target at 2 R, out at the market after six bars without it. Whatever trades those rules
// give on the bars is what the run shows: no entry is picked by its outcome.
const LAB_HOLD = 6;
const LAB_ATR = 14;
const LAB_ATR_STOP = 1.5;
const LAB_MAX_OPEN = 2;
// No entry this close to a run's end: a trade has its two six-bar horizons and its close inside the run.
const LAB_LAST_ENTRY = 2 * LAB_HOLD + 2;
// The research run from May 2022 to the holdout's eve, its strategy reviewed fifteen weeks in.
const LAB_RESEARCH_FROM = deskTime('2022-05-01');
const LAB_REVIEW_AFTER = 72;
// The first orders were placed before the orders kept their stop and before their changes were logged.
const LAB_OLD_TRADES = 3;
const PULLBACK = 'MA20 pullback';
const BREAKOUT = 'range breakout';
const LAB_STRATEGY_V1 = `## Setups
- **MA20 pullback**: close above the MA60, MA20 above the MA60, a low of the last three bars on or under the MA20, close above it.
- **range breakout**: close above the high of the previous twenty sessions, volume over 1.5 times its twenty-session average.

## Orders and risk
Buy stop at the high of the signal bar for the next session, cancelled if not touched. Stop 1.5 ATR(14) under that entry price, target at twice the risk, out at the market after six bars without the target. 1% of the NAV at the stop, two positions at most, never the same stock twice.`;
const LAB_STRATEGY_V2 = `${LAB_STRATEGY_V1}

## Revision 2
The pullbacks keep their rules, with their management written down: at +1 R on a close, stop at the entry and half out at the target; past the target, the rest trailed under the low of the last three bars, six bars at most.`;
const LAB_UNIVERSE = `The lab’s six US stocks: ${LAB_SYMBOLS.join(', ')}.`;
const LAB_ENTRY_ORDER = 'buy stop at the high of the signal bar for the next session, cancelled if not touched.';
// Version 2's setups as rules a trader could follow by hand (lab_write_strategy's `rules`), as the seed plays them.
const LAB_RULES_V2 = [
  {
    setup: PULLBACK, timeframe: '1D', universe: LAB_UNIVERSE,
    entry: `Close above the MA60, MA20 above the MA60, a low of the last three bars on or under the MA20, close above it: ${LAB_ENTRY_ORDER}`, stop: '1.5 ATR(14) under the entry order’s price.',
    exit: 'Target at 2 R. At +1 R on a close, stop at the entry and half out at the target; past the target, the rest trailed under the low of the last three bars and closed six bars later. Without the target, closed at the market after six bars.', size: '1% of the NAV at the stop, two positions at most, never the same stock twice.', invalidation: 'The stop: no other early exit.',
  },
  {
    setup: BREAKOUT, timeframe: '1D', universe: LAB_UNIVERSE,
    entry: `Close above the high of the previous 20 sessions, volume over 1.5 times its 20-session average: ${LAB_ENTRY_ORDER}`, stop: '1.5 ATR(14) under the entry order’s price.',
    exit: 'Target at 2 R, closed at the market after six bars without it.', size: '1% of the NAV at the stop, two positions at most, never the same stock twice.', invalidation: 'The stop: no other early exit.',
  },
];

type SeedFill = Parameters<ReturnType<typeof createLabStore>['fills']['insert']>[1];
type SeedChange = Parameters<ReturnType<typeof createLabStore>['changes']['record']>[1];
type SeedClose = { at: number; summary: string; note: string };
type SeedTrade = { placedAt: number; version: number; exit: 'stop' | 'target' | 'time' | 'unfilled'; closedAt: number };
type SeedTrades = { orders: LabOrder[]; fills: SeedFill[]; changes: SeedChange[]; closes: SeedClose[]; trades: SeedTrade[] };

const mean = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
const evening = (bar: Bar) => bar.time + 18 * HOUR;

// The setup a bar's close gives, with what Hermes read on it; null for none.
function setupAt(s: readonly Bar[], i: number): { setup: string; why: string } | null {
  const bar = s[i]!;
  const closes = (n: number) => s.slice(i - n + 1, i + 1).map((b) => b.close);
  const ma20 = mean(closes(20));
  const ma60 = mean(closes(60));
  if (bar.close > ma60 && ma20 > ma60 && bar.close > ma20 && Math.min(...s.slice(i - 2, i + 1).map((b) => b.low)) <= ma20) {
    return { setup: PULLBACK, why: `above its MA60 (${formatQuote(round(ma60))}), a pullback to the MA20 (${formatQuote(round(ma20))}) in the last three bars, close above it` };
  }
  const prior = s.slice(i - 20, i);
  const high = Math.max(...prior.map((b) => b.high));
  const volume = bar.volume / mean(prior.map((b) => b.volume));
  if (bar.close > high && volume > 1.5) return { setup: BREAKOUT, why: `close above the twenty-session high (${formatQuote(high)}), volume ${volume.toFixed(1)} times its average` };
  return null;
}

// The NAV at every close: the cash the fills left, plus what is held at that bar's close.
function labEquity(bars: Map<string, Bar[]>, times: readonly number[], fills: readonly SeedFill[]) {
  return times.map((time) => {
    const done = fills.filter((f) => f.executedAt <= time);
    const cash = LAB_CAPITAL + done.reduce((sum, f) => sum + (f.side === 'SELL' ? 1 : -1) * f.qty * f.price - (f.commission ?? 0), 0);
    const held = new Map<string, number>();
    for (const f of done) held.set(f.symbol, (held.get(f.symbol) ?? 0) + (f.side === 'BUY' ? f.qty : -f.qty));
    const value = [...held].reduce((sum, [symbol, qty]) => sum + qty * (bars.get(symbol)!.find((bar) => bar.time === time)?.close ?? 0), 0);
    return { time, nav: round(cash + value), cash: round(cash) };
  });
}

// A run's trades from bar `from` to bar `to`, as the lab's ledger fills them (engine/src/lab/ledger.ts): a stop entry at
// its price slipped a tick or at the open past it, a stop exit at its price slipped a tick or at the open past it (on the entry's bar at its price), a
// target not before the bar after the entry and never on a bar its stop is reached, a close at the next open slipped a
// tick; a partial exit cuts the stop to the size left. `managed`: version 2's management of its pullbacks.
function labRun(bars: Map<string, Bar[]>, from: number, to: number, versionAt: (i: number) => number, oldTrades: number): SeedTrades {
  const out: SeedTrades = { orders: [], fills: [], changes: [], closes: [], trades: [] };
  const limit = DEFAULT_LIMIT_CONFIG.limits.TRADE_RISK_PCT;
  const atrs = new Map([...bars].map(([symbol, s]) => [symbol, averageTrueRange(s.map((b) => ({ timestamp: b.time, high: b.high, low: b.low, close: b.close })), LAB_ATR)]));
  const busy: { symbol: string; from: number; to: number }[] = [];
  for (let i = from; i <= to - LAB_LAST_ENTRY; i++) {
    for (const symbol of LAB_SYMBOLS) {
      const open = busy.filter((b) => b.from <= i && i < b.to);
      if (open.length >= LAB_MAX_OPEN || open.some((b) => b.symbol === symbol)) continue;
      const s = bars.get(symbol)!;
      const signal = setupAt(s, i);
      if (!signal) continue;
      const { setup, why } = signal;
      const version = versionAt(i);
      const managed = version === 2 && setup === PULLBACK;
      const kept = out.trades.length >= oldTrades;
      const logged = kept;
      const tick = tickOf(symbol);
      const placedAt = evening(s[i]!);
      const nav = labEquity(bars, [s[i]!.time], out.fills)[0]!.nav;
      const price = s[i]!.high;
      const stop0 = round(price - LAB_ATR_STOP * atrs.get(symbol)![i]!.atr!);
      const risk = price - stop0;
      const target = round(price + 2 * risk);
      const qty = Math.floor((nav * limit) / 100 / risk);
      // A stop too wide for one share under the limit: the guard would refuse the order.
      if (qty < 1) continue;
      const measured = ((qty * risk) / nav) * 100;
      const bracket = randomUUID();
      const leg = (role: LabOrder['role'], orderType: LabOrder['orderType'], legPrice: number | null, at: number, decision: LabOrder['decision'] = null, id = `${bracket}-${role}`, inBracket = bracket): LabOrder => ({
        id, symbol, currency: 'USD', side: 'LONG', role, orderType, price: legPrice, qty, bracket: inBracket, status: 'cancelled', placedAt: at, filledAt: null, decision,
      });
      const entryLeg = leg('entry', 'STP', price, placedAt, {
        thesis: `${setup}: ${symbol} ${why}; buy stop at the bar’s high.`,
        invalidation: `The stop at ${formatQuote(stop0)}, 1.5 ATR(14) under the entry.`,
        setup, strategyVersion: version, riskPct: limit,
        checks: [{ kind: 'TRADE_RISK_PCT', measured, limit, state: measured >= limit * DEFAULT_LIMIT_CONFIG.nearRatio ? 'near' : 'ok' }],
        ...(kept ? { stop: stop0, target } : {}),
      });
      const stopLeg = leg('stop', 'STP', stop0, placedAt);
      const targetLeg = leg('target', 'LMT', target, placedAt);
      out.orders.push(entryLeg, stopLeg, targetLeg);
      const fill = (order: LabOrder, size: number, at: number, bar: Bar): SeedFill => {
        order.status = 'filled';
        order.filledAt = bar.time;
        return { execId: `${order.id}.${bar.time}`, symbol, currency: 'USD', side: order.role === 'entry' ? 'BUY' : 'SELL', qty: size, price: round(at), executedAt: bar.time, fxToBase: 1, commission: LAB_COMMISSION, orderId: order.id, bracket: order.bracket, role: order.role };
      };
      const change = (order: LabOrder, at: Bar, kind: SeedChange['change'], before: number | null, after: number | null) => {
        if (logged) out.changes.push({ orderId: order.id, at: evening(at), change: kind, before, after });
      };
      const k = i + 1;
      const trade: SeedTrade = { placedAt, version, exit: 'unfilled', closedAt: evening(s[k]!) };
      out.trades.push(trade);
      // Not reached in its session: Hermes cancels it at that close, its exits with it.
      if (s[k]!.high < price) {
        change(entryLeg, s[k]!, 'cancel', null, null);
        busy.push({ symbol, from: i, to: k });
        continue;
      }
      const entry = Math.max(price + tick, s[k]!.open);
      out.fills.push(fill(entryLeg, qty, entry, s[k]!));
      let stop = stop0;
      let held = qty;
      let targetQty = qty;
      let atOneR = false;
      let partial: number | null = null;
      for (let j = k; ; j++) {
        const bar = s[j]!;
        if (bar.low <= stop) {
          stopLeg.qty = held;
          out.fills.push(fill(stopLeg, held, j === k ? stop - tick : Math.min(bar.open, stop - tick), bar));
          Object.assign(trade, { exit: 'stop', closedAt: bar.time });
          busy.push({ symbol, from: i, to: j });
          break;
        }
        if (j > k && partial === null && bar.high >= target) {
          out.fills.push(fill(targetLeg, targetQty, Math.max(bar.open, target), bar));
          held -= targetQty;
          if (held === 0) {
            Object.assign(trade, { exit: 'target', closedAt: bar.time });
            busy.push({ symbol, from: i, to: j });
            break;
          }
          stopLeg.qty = held;
          partial = j;
        }
        // Hermes at the close: the six bars out, then the management.
        if (j >= (partial ?? k) + LAB_HOLD) {
          const next = s[j + 1]!;
          const close = { ...leg('target', 'MKT', null, evening(bar), null, `close-${bracket}-target`, `close-${bracket}`), qty: held };
          out.orders.push(close);
          change(stopLeg, bar, 'cancel', null, null);
          if (partial === null) change(targetLeg, bar, 'cancel', null, null);
          out.fills.push(fill(close, held, next.open - tick, next));
          Object.assign(trade, { exit: partial === null ? 'time' : 'target', closedAt: next.time });
          out.closes.push(partial === null
            ? { at: evening(bar), summary: `${symbol}: six bars without the target, I exit at the market as the setup says.`, note: `${symbol} closed: the ${setup} did not reach its target in six bars. Out at the open.${atOneR ? ' The stop had been at the entry since +1 R.' : ''}` }
            : { at: evening(bar), summary: `${symbol}: half taken at the target, the rest closed six bars later as the rule says.`, note: `Rest of ${symbol} closed: six bars since the target, the trailing stop at ${formatQuote(stop)}. Out at the open.` });
          busy.push({ symbol, from: i, to: j + 1 });
          break;
        }
        if (!managed) continue;
        if (!atOneR && partial === null && bar.close >= entry + risk) {
          atOneR = true;
          change(stopLeg, bar, 'price', stop, round(entry));
          stop = round(entry);
          const half = Math.floor(qty / 2);
          if (half >= 1) {
            change(targetLeg, bar, 'qty', qty, half);
            targetLeg.qty = half;
            targetQty = half;
          }
        }
        if (partial !== null) {
          const trail = round(Math.min(...s.slice(j - 2, j + 1).map((b) => b.low)) - tick);
          if (trail > stop) {
            change(stopLeg, bar, 'price', stop, trail);
            stop = trail;
          }
        }
      }
      stopLeg.price = stop;
    }
  }
  return out;
}

export function seedLab(labPath: string, now = Date.now()): void {
  const db = openDatabase(labPath);
  const lab = createLabStore(db);
  const bars = new Map<string, Bar[]>();
  for (const stock of LAB_STOCKS.filter((item) => LAB_SYMBOLS.includes(item.symbol))) {
    const series = generatedBars(stock.symbol, '1D', LAB_HISTORY_END);
    bars.set(stock.symbol, series);
    lab.symbols.upsert({ symbol: stock.symbol, name: stock.name, currency: 'USD', exchange: 'NASDAQ', minTick: tickOf(stock.symbol) });
    lab.bars.insert(stock.symbol, series);
    lab.symbols.harvested(stock.symbol, now, 'simulated', 'none');
  }
  const allBars = bars.get('AAPL')!;
  // The research run's clock: the last bar before the holdout.
  const clockIndex = allBars.findLastIndex((bar) => bar.time < LAB_HOLDOUT_FROM);
  const startIndex = allBars.findIndex((bar) => bar.time >= LAB_RESEARCH_FROM);
  const reviewIndex = startIndex + LAB_REVIEW_AFTER;
  const startTime = allBars[startIndex]!.time;
  const clock = allBars[clockIndex]!.time;
  const revisedAt = allBars[reviewIndex]!.time;
  const runId = randomUUID();
  const research = labRun(bars, startIndex, clockIndex, (i) => (i < reviewIndex ? 1 : 2), LAB_OLD_TRADES);
  // The change log started with the fourth order: the orders before it were marked then, as the migration does.
  const logStart = research.trades[LAB_OLD_TRADES]!.placedAt;
  const fx = { EUR: 1.08, USD: 1, HKD: 0.13 };
  const equity = labEquity(bars, allBars.slice(startIndex, clockIndex + 1).map((bar) => bar.time), research.fills);
  lab.runs.create({
    id: runId, name: LAB_RUN_NAME, createdAt: now - 3 * DAY, capital: LAB_CAPITAL, baseCurrency: 'USD', fxToBase: fx, startTime, endTime: LAB_HOLDOUT_FROM - 1, clock, status: 'done',
    turns: 42, maxTurns: 300, limits: DEFAULT_LIMIT_CONFIG, strategyVersion: 2, cash: equity.at(-1)!.cash, turnOpenedAt: null, notice: null, blind: false, source: null, barSource: 'simulated', companyEvents: false,
  });
  for (const order of research.orders) lab.orders.insert(runId, order);
  for (const fill of research.fills) lab.fills.insert(runId, fill);
  for (const order of research.orders.filter((o) => o.placedAt < logStart)) lab.changes.record(runId, { orderId: order.id, at: logStart, change: 'log_start', before: null, after: null });
  for (const change of research.changes) lab.changes.record(runId, change);
  for (const point of equity) lab.equity.record(runId, point);
  // The review quotes the trades closed by then, as the run's records give them.
  const reviewed = research.trades.filter((trade) => trade.exit !== 'unfilled' && trade.closedAt <= revisedAt);
  const count = (exit: SeedTrade['exit']) => reviewed.filter((trade) => trade.exit === exit).length;
  lab.strategy.write(runId, { version: 1, writtenAt: startTime, body: LAB_STRATEGY_V1, reason: 'First version: two continuation setups, 1% of risk.' });
  lab.strategy.write(runId, { version: 2, writtenAt: revisedAt, body: LAB_STRATEGY_V2, reason: 'Review: how pullbacks are managed, written down.', rules: LAB_RULES_V2 });
  lab.notes.write(runId, { id: randomUUID(), writtenAt: revisedAt, kind: 'review', body: `Review: ${reviewed.length} closed trades (${count('stop')} at the stop, ${count('target')} at the target, ${count('time')} at six bars), too few to decide on a figure. I keep both setups and write down how pullbacks are managed: at +1 R, stop at the entry and half out at the target. Version 2 written.` });
  // The last turn's note, at its start (a note is dated by the run's clock, which stands still through its turn): what
  // the rules gave on that close.
  const lastTurn = clockIndex - 5;
  const signal = LAB_SYMBOLS.map((symbol) => ({ symbol, found: setupAt(bars.get(symbol)!, lastTurn) })).find((s) => s.found);
  lab.notes.write(runId, { id: randomUUID(), writtenAt: allBars[lastTurn]!.time, kind: 'turn', body: signal ? `${signal.symbol} gives a ${signal.found!.setup}, but the run ends before its six bars: no entry. Next look in five bars.` : 'No setup today: no pullback to the MA20 in a trend, no range breakout on volume. Next look in five bars.' });
  // The turns Hermes closed a trade in, numbered on the way to the last three, then those.
  research.closes.forEach((close, i) => {
    const n = 40 - research.closes.length + i;
    lab.turns.open(runId, { n, clockStart: close.at, openedAt: now - (60 - n) * HOUR });
    lab.turns.end(runId, n, { clockEnd: close.at + DAY, wake: { onFill: true }, summary: close.summary, endedAt: now - (60 - n) * HOUR + 4 * 60_000, events: [] });
    lab.notes.write(runId, { id: randomUUID(), writtenAt: close.at, kind: 'turn', body: close.note });
  });
  for (const n of [40, 41, 42]) {
    const from = allBars[clockIndex - (43 - n) * 5]!.time;
    const to = allBars[clockIndex - (42 - n) * 5]!.time;
    const held = research.fills.filter((f) => f.executedAt <= to).reduce((sum, f) => sum + (f.side === 'BUY' ? f.qty : -f.qty), 0) > 0;
    const raised = research.changes.some((c) => c.change === 'price' && c.at > from && c.at <= to);
    lab.turns.open(runId, { n, clockStart: from, openedAt: now - (43 - n) * HOUR });
    lab.turns.end(runId, n, { clockEnd: to, wake: { bars: 5 }, summary: held ? (raised ? 'Position held, stop raised.' : 'Position held, next look in five bars.') : 'Nothing to do, next look in five bars.', endedAt: now - (43 - n) * HOUR + 3 * 60_000, events: [] });
  }

  // Version 2's holdout: the half-year research never saw, played once with the strategy frozen.
  const holdoutId = randomUUID();
  const holdoutStart = clockIndex + 1;
  const holdout = labRun(bars, holdoutStart, allBars.length - 1, () => 2, 0);
  const holdoutEquity = labEquity(bars, allBars.slice(holdoutStart).map((bar) => bar.time), holdout.fills);
  lab.runs.create({
    id: holdoutId, name: LAB_HOLDOUT_NAME, createdAt: now - 2 * DAY, capital: LAB_CAPITAL, baseCurrency: 'USD', fxToBase: fx, startTime: allBars[holdoutStart]!.time, endTime: null, clock: allBars.at(-1)!.time, status: 'done',
    turns: 31, maxTurns: 300, limits: DEFAULT_LIMIT_CONFIG, strategyVersion: 1, cash: holdoutEquity.at(-1)!.cash, turnOpenedAt: null, notice: 'End of the harvested history.', blind: false, source: { runId, version: 2 }, barSource: 'simulated', companyEvents: false,
  });
  // The holdout's one version is research's second: its trades carry its own number.
  for (const order of holdout.orders) lab.orders.insert(holdoutId, order.decision ? { ...order, decision: { ...order.decision, strategyVersion: 1 } } : order);
  for (const fill of holdout.fills) lab.fills.insert(holdoutId, fill);
  for (const change of holdout.changes) lab.changes.record(holdoutId, change);
  for (const point of holdoutEquity) lab.equity.record(holdoutId, point);
  lab.strategy.write(holdoutId, { version: 1, writtenAt: allBars[holdoutStart]!.time, body: LAB_STRATEGY_V2, reason: `Strategy v2 of the run “${LAB_RUN_NAME}” taken over, for a check on another period.`, rules: LAB_RULES_V2 });
  db.close();
}

// Hermes' Elliott analysis of NVDA, two hours old, in the desk's shape: the AI tab shows it folded.
const ANALYSIS = [
  'NVDA is finishing its fourth wave: a three-leg pullback to the fifty-day average, bullish bias over three weeks.',
  '## In short',
  '- The drop from the October top reads as a zigzag, not an impulse: a correction, not a reversal.',
  '- The oscillator makes a shallower low than the previous one: the selling pressure is fading.',
  '- Volume over the last three sessions is below its average: nobody is selling the dip.',
  '## Levels',
  '- 104.90 — low of wave 2, invalidation',
  '- 112.00 — fifty-day average, buying zone',
  '- 121.50 — top of wave 3, first target',
  '- 128–131 — wave 5 extension',
  '## Scenarios',
  '- Bullish: a close above 115.20 on volume, wave 5 towards 128–131.',
  '- Bearish: a close below 104.90, the rise since April was only a correction.',
  '- I favour the bullish one: clean zigzag, oscillator divergence, the average holds.',
  '## What to watch',
  '- Thursday’s session: earnings release, no entry the day before.',
  '## Detail',
  'Impulse from 86.20 confirmed on both scales: 1 at 104.30, 2 at 94.80 (61.8% of 1), 3 at 121.50 (1.65 × 1), 4 as a zigzag a 113.40 b 118.10 c 110.20 (38.2% of 3, inside the 4 of 3). EWO: peak +9.4 on 3, low −2.1 on 4 against −5.8 in June: divergence. Relative volume 0.7× over three sessions. Medium confidence: the 4 may stretch into a flat.',
].join('\n');

// Enough daily calls for Hermes' record to give rates (shared/analysis-record.ts: five at least), a few of them wrong.
const PAST_CALLS = [
  { symbol: 'AAPL', daysBack: 48, bias: 'haussier' },
  { symbol: 'MSFT', daysBack: 40, bias: 'baissier' },
  { symbol: 'TSLA', daysBack: 64, bias: 'haussier' },
  { symbol: 'AMZN', daysBack: 32, bias: 'baissier' },
  { symbol: 'META', daysBack: 56, bias: 'haussier' },
  { symbol: 'NVDA', daysBack: 56, bias: 'haussier' },
  { symbol: 'GOOGL', daysBack: 48, bias: 'haussier' },
  { symbol: 'AAPL', daysBack: 25, bias: 'haussier' },
  { symbol: 'META', daysBack: 25, bias: 'haussier' },
  { symbol: 'MSFT', daysBack: 64, bias: 'haussier' },
] as const;
const CALL_STOP = 0.05;
const CALL_TARGET = 0.08;
const callAnswer = (symbol: string, long: boolean) =>
  long
    ? `${symbol}: the pullback held the fifty-day average, bullish bias over three weeks.`
    : `${symbol}: lower highs under the fifty-day average, bearish bias over three weeks.`;
const callInvalidation = (long: boolean, stop: number) =>
  `A close ${long ? 'below' : 'above'} ${formatQuote(stop)}.`;

export function seedAnalysis(listsPath: string, now = Date.now()): void {
  const db = openDatabase(listsPath);
  const analyses = createAnalysisStore(db);
  const asked = analyses.create({ symbol: 'NVDA', period: '1D', kind: 'elliott', question: '', indicators: [{ name: 'MA', params: [20, 50] }, { name: 'VOLB', params: [20, 30, 0, 3, 0.25] }], visible: null, session: 'regular' }, now - 2 * HOUR);
  analyses.record(asked.id, { answer: ANALYSIS, bias: 'haussier', chosenIndicators: [{ name: 'EWO', params: [5, 35] }, { name: 'VOLB', params: [20, 30, 0, 3, 0.25] }], drawingIds: [], plan: { entry: 112, stop: 104.9, target: 128, invalidation: 'A close below 104.90.' } }, now - 2 * HOUR + 6 * 60_000);
  // His past calls, scored as the engine scores them, on the generated market's daily bars.
  for (const call of PAST_CALLS) {
    const bars = generatedBars(call.symbol, '1D', now);
    const day = bars[bars.length - 1 - call.daysBack]!;
    const at = day.time + 15 * HOUR;
    const long = call.bias === 'haussier';
    const stop = round(day.close * (long ? 1 - CALL_STOP : 1 + CALL_STOP));
    const plan = { entry: round(day.close), stop, target: round(day.close * (long ? 1 + CALL_TARGET : 1 - CALL_TARGET)), invalidation: callInvalidation(long, stop) };
    const done = analyses.create({ symbol: call.symbol, period: '1D', kind: 'standard', question: '', indicators: [{ name: 'MA', params: [20, 50] }], visible: null, session: 'regular' }, at);
    analyses.record(done.id, { answer: callAnswer(call.symbol, long), bias: call.bias, chosenIndicators: [], drawingIds: [], plan }, at + 5 * 60_000);
    analyses.score(done.id, outcomeOf(bars, at, plan));
  }
  db.close();
}
