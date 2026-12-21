import { LAB_DEFAULTS, type LabExitReason, type LabLevelSource, type LabOrder, type LabOrderChange, type LabTrade, type LabTradePlan, type LabTradeStep } from '../../../shared/lab.ts';
import type { Bar } from '../../../shared/schemas.ts';
import type { Trade } from '../trades/match-trades.ts';
import type { LabFill } from './lab-store.ts';

// A trade of the lab in full, pure: its plan, its life step by step, how it ended and what the bars did meanwhile, read
// from its orders, their fills and the changes Hermes made. Nothing is guessed: a value the records do not hold is
// null, a move they keep only the result of has no date.

export type Planned = { price: number; source: LabLevelSource } | null;
type Detail = Pick<LabTrade, 'bracket' | 'plan' | 'steps' | 'exit' | 'closeTurn' | 'risk' | 'slippage' | 'excursion' | 'changesFrom'>;

export type DetailInput = {
  trade: Pick<Trade, 'side' | 'openedAt' | 'closedAt' | 'entryPrice' | 'maxQty' | 'entryFxToBase' | 'execIds'>;
  // The run's fills and changes: the trade's are picked from them.
  fills: readonly LabFill[];
  changes: readonly LabOrderChange[];
  // Every leg of the trade's brackets, its close at the market included.
  legs: readonly LabOrder[];
  // A bracket's stop and target as planned, and where each is known from.
  planned: (bracket: string) => { stop: Planned; target: Planned };
  // The stop the trade's R is measured against.
  stop: number | null;
  // The stock's bars from the entry's to the exit's, or to the clock while open.
  bars: readonly Bar[];
  tick: number;
  runDone: boolean;
  navAt: (time: number) => number | null;
  lastClose: (time: number) => number | null;
  // The turn that opened at a clock, its summary and its turn notes.
  turnAt: (clock: number) => LabTrade['closeTurn'];
};

// The order Hermes sends to close a position at the market lives in a bracket of its own (lab_close_position).
const isClose = (bracket: string) => bracket.startsWith('close-');
const ROLE_ORDER = { fill: 0, placed: 1, change: 1, close: 1 } as const;

// The lab's charge against a fill, per share, and whether it filled at the open past its price: at the market, the
// slippage always; a stop at its price slipped, or at the open past it; a limit at its price, or better at the open.
function slippageOf(order: LabOrder | undefined, fill: LabFill, tick: number): { slippage: number; gap: boolean } {
  const charged = LAB_DEFAULTS.slippageTicks * tick;
  if (!order || order.orderType === 'MKT' || order.price === null) return { slippage: order ? charged : 0, gap: false };
  const against = fill.side === 'BUY' ? 1 : -1;
  if (order.orderType === 'STP') {
    const slipped = order.price + against * charged;
    return Math.abs(fill.price - slipped) < tick / 2 ? { slippage: charged, gap: false } : { slippage: 0, gap: true };
  }
  return { slippage: 0, gap: Math.abs(fill.price - order.price) >= tick / 2 };
}

export function labTradeDetail(input: DetailInput): Detail {
  const { trade, legs, tick } = input;
  const legOf = new Map(legs.map((leg) => [leg.id, leg]));
  const fills = input.fills.filter((fill) => trade.execIds.includes(fill.execId)).toSorted((a, b) => a.executedAt - b.executedAt || a.execId.localeCompare(b.execId));
  const changes = input.changes.filter((change) => legOf.has(change.orderId));
  const priceChanges = (orderId: string) => changes.filter((change) => change.orderId === orderId && change.change === 'price');
  // An order's price when it was placed: before its first recorded move, else the one it kept.
  const placedPrice = (leg: LabOrder) => priceChanges(leg.id)[0]?.before ?? leg.price;
  const brackets = [...new Set(fills.map((fill) => fill.bracket))];
  const firstEntryAt = fills.find((fill) => fill.role === 'entry')?.executedAt ?? trade.openedAt;
  const steps: LabTradeStep[] = [];

  for (const bracket of brackets) {
    const bracketLegs = legs.filter((leg) => leg.bracket === bracket);
    if (isClose(bracket)) {
      const close = bracketLegs[0];
      if (close) steps.push({ kind: 'close', at: close.placedAt });
      continue;
    }
    const entry = bracketLegs.find((leg) => leg.role === 'entry');
    if (!entry) continue;
    const planned = input.planned(bracket);
    steps.push({ kind: 'placed', at: entry.placedAt, orderType: entry.orderType, price: placedPrice(entry), qty: entry.qty, stop: planned.stop?.price ?? null, stopSource: planned.stop?.source ?? null, target: planned.target?.price ?? null, targetSource: planned.target?.source ?? null });
    // A stop or a target whose price differs from the plan without a recorded move explaining it: moved, when unknown.
    for (const role of ['stop', 'target'] as const) {
      const leg = bracketLegs.find((each) => each.role === role);
      const plan = planned[role];
      if (!leg || !plan || plan.source === 'order') continue;
      const first = placedPrice(leg);
      if (first !== null && Math.abs(first - plan.price) >= tick / 2) steps.push({ kind: 'change', at: null, role, change: 'price', before: plan.price, after: first, rebuilt: plan.source === 'risk' });
    }
  }
  for (const change of changes) {
    if (change.change === 'log_start') continue;
    steps.push({ kind: 'change', at: change.at, role: legOf.get(change.orderId)!.role, change: change.change, before: change.before, after: change.after, rebuilt: false });
  }

  let held = 0;
  let entered = false;
  let slippage = 0;
  for (const fill of fills) {
    const order = legOf.get(fill.orderId);
    const signed = fill.side === 'BUY' ? fill.qty : -fill.qty;
    held += signed;
    const role = fill.role as LabOrder['role'];
    const charge = slippageOf(order, fill, tick);
    slippage += charge.slippage * fill.qty * fill.fxToBase;
    steps.push({
      kind: 'fill', at: fill.executedAt, role, close: isClose(fill.bracket), orderType: order?.orderType ?? 'MKT', orderPrice: order?.price ?? null, qty: fill.qty, price: fill.price,
      commission: fill.commission ?? 0, ...charge, partial: role !== 'entry' && Math.abs(held) > 1e-9, add: role === 'entry' && entered,
    });
    if (role === 'entry') entered = true;
  }
  // Fills first at a clock: a bar fills, then Hermes reads its close and acts. A move without a date after the entry.
  const keyOf = (step: LabTradeStep) => step.at ?? firstEntryAt;
  steps.sort((a, b) => keyOf(a) - keyOf(b) || ROLE_ORDER[a.kind] - ROLE_ORDER[b.kind] || (a.at === null ? 1 : 0) - (b.at === null ? 1 : 0));

  const last = fills.at(-1);
  const exit: LabExitReason = trade.closedAt === null ? (input.runDone ? 'runEnded' : 'open') : last?.role === 'stop' ? 'stop' : last && isClose(last.bracket) ? 'closed' : 'target';
  const closeLeg = exit === 'closed' ? legs.find((leg) => isClose(leg.bracket) && leg.id === last?.orderId) : undefined;
  const starts = changes.filter((change) => change.change === 'log_start').map((change) => change.at);

  const fx = trade.entryFxToBase;
  const risk = input.stop !== null && trade.entryPrice !== null && fx !== null ? Math.abs(trade.entryPrice - input.stop) * trade.maxQty * fx : null;
  return {
    bracket: brackets.find((bracket) => !isClose(bracket)) ?? null,
    plan: planOf(input, brackets, placedPrice),
    steps,
    exit,
    closeTurn: closeLeg ? input.turnAt(closeLeg.placedAt) : null,
    risk: risk !== null && risk > 0 ? risk : null,
    slippage,
    excursion: excursionOf(trade, input.bars),
    changesFrom: starts.length > 0 ? Math.min(...starts) : null,
  };
}

// The plan of the trade's first bracket: what Hermes asked, and what the guard measured when the order was placed.
function planOf(input: DetailInput, brackets: readonly string[], placedPrice: (leg: LabOrder) => number | null): LabTradePlan | null {
  const bracket = brackets.find((each) => !isClose(each));
  const entry = bracket === undefined ? undefined : input.legs.find((leg) => leg.bracket === bracket && leg.role === 'entry');
  if (!bracket || !entry?.decision) return null;
  const { decision } = entry;
  const planned = input.planned(bracket);
  const risk = decision.checks.find((check) => check.kind === 'TRADE_RISK_PCT');
  const price = placedPrice(entry);
  return {
    placedAt: entry.placedAt,
    orderType: entry.orderType,
    entry: price,
    reference: price ?? input.lastClose(entry.placedAt),
    qty: entry.qty,
    stop: planned.stop?.price ?? null,
    stopSource: planned.stop?.source ?? null,
    target: planned.target?.price ?? null,
    targetSource: planned.target?.source ?? null,
    riskAsked: decision.riskPct,
    riskPct: risk?.measured ?? null,
    riskLimit: risk?.limit ?? null,
    nav: input.navAt(entry.placedAt),
    thesis: decision.thesis,
    invalidation: decision.invalidation,
    setup: decision.setup,
    strategyVersion: decision.strategyVersion,
  };
}

// The worst and the best the bars went from the average entry, per share, whole bars counted.
function excursionOf(trade: DetailInput['trade'], bars: readonly Bar[]): LabTrade['excursion'] {
  if (trade.entryPrice === null || bars.length === 0) return null;
  const low = Math.min(...bars.map((bar) => bar.low));
  const high = Math.max(...bars.map((bar) => bar.high));
  const entry = trade.entryPrice;
  const [adverse, favourable] = trade.side === 'LONG' ? [entry - low, high - entry] : [high - entry, entry - low];
  return { bars: bars.length, adverse: Math.max(0, adverse), favourable: Math.max(0, favourable) };
}
