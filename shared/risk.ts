import { FLOOR_LIMITS, isCurrency, LIMIT_KINDS } from './schemas.ts';
import type { Account, Check, CheckState, Currency, FxRates, Instrument, LimitConfig, LimitKind, OpenPosition, OrderType, PlanLevel, PriceIncrement, Side, WorkingOrder } from './schemas.ts';

export type Plan = { side: Side } & Record<PlanLevel, number>;

// A stock's price step when the broker says none: a cent.
export const DEFAULT_TICK = 0.01;

// The engine's limits until the trader changes one.
export const DEFAULT_LIMIT_CONFIG: LimitConfig = {
  limits: {
    TRADE_RISK_PCT: 1,
    POSITION_PCT: 20,
    DAY_LOSS_PCT: 1.5,
    TRADES_PER_DAY: 4,
    MARGIN_CUSHION_PCT: 20,
  },
  nearRatio: 0.9,
  dayLock: false,
};

// The stops that guard a position now, or its targets. The leg of a bracket whose entry has not filled at all is inactive
// at IBKR: it guards nothing yet. Once the entry fills in part, the leg is live.
export function activeExits(orders: readonly WorkingOrder[], role: 'stop' | 'target'): WorkingOrder[] {
  const waiting = new Map(orders.filter((o) => o.role === 'entry' && o.bracket !== null).map((o) => [o.bracket, o.qty]));
  return orders.filter((o) => o.role === role && !((waiting.get(o.bracket) ?? 0) >= o.qty));
}
export const activeStops = (orders: readonly WorkingOrder[]) => activeExits(orders, 'stop');
export type PlanIssue = 'MISSING_PRICE' | 'NON_POSITIVE_PRICE' | 'STOP_WRONG_SIDE' | 'TARGET_WRONG_SIDE';
// By the risk taken, or by a number of shares the trader typed, whatever risk it makes.
// lot: the shares the stock trades by (a Hong Kong board lot), the size rounded down to it.
export type Sizing = { riskPct: number; nav: number; fxToBase: number; shares?: number; lot?: number };
export type PlanDistance = { stopPct: number; targetPct: number };

// The risks offered at a click, in % of the capital, the middle one by default, and the bar that sets any other: by
// `fine` notches up to what is commonly held too much for one trade, then by `coarse` ones, under a warning.
export const RISK_PRESETS = [0.25, 0.5, 1] as const;
export const DEFAULT_RISK_PCT: number = RISK_PRESETS[1];
export const RISK_BAR = { max: 100, warned: 2, fine: 0.25, coarse: 0.5 };
// A new order's: none chosen yet, no size before the trader picks a risk or types a number of shares.
export const NO_RISK = 0;
export const unsized = ({ riskPct, shares }: Pick<Sizing, 'riskPct' | 'shares'>) => riskPct === NO_RISK && shares === undefined;
const TICK_TOLERANCE = 1e-6;

export function tickDecimals(tick: number): number {
  const [, decimals = ''] = String(tick).split('.');
  return decimals.length;
}

export const roundToTick = (value: number, tick: number) =>
  Number((Math.round(value / tick) * tick).toFixed(tickDecimals(tick)));

export const isOnTick = (value: number, tick: number) =>
  Math.abs(roundToTick(value, tick) - value) < tick * TICK_TOLERANCE;

export function tickAt(bands: readonly PriceIncrement[], price: number): number | null {
  const band = bands.filter((step) => step.lowEdge <= price).sort((a, b) => b.lowEdge - a.lowEdge)[0];
  return band?.increment ?? null;
}

export type TickRule = (price: number) => number;

export const tickRule =
  ({ tickBands, minTick }: Pick<Instrument, 'tickBands' | 'minTick'>): TickRule =>
  (price) =>
    tickAt(tickBands, price) ?? minTick;

// A stock the desk does not follow is priced to the cent.
export function tickOfStock(instruments: readonly Pick<Instrument, 'symbol' | 'tickBands' | 'minTick'>[], symbol: string): TickRule {
  const instrument = instruments.find((i) => i.symbol === symbol);
  return instrument ? tickRule(instrument) : () => DEFAULT_TICK;
}

export const snapToTick = (value: number, tickOf: TickRule) => roundToTick(value, tickOf(value));

export const distancePct = (plan: Plan, level: PlanLevel) => ((plan[level] - plan.entry) / plan.entry) * 100;

// held: the position is already open the plan's way. Its stop may then be moved past the entry, a gain locked, as long
// as it stays short of the target; a trade still to open keeps its stop on the loss side of its entry.
export function planIssue(plan: Plan): PlanIssue | null {
  if (![plan.entry, plan.stop, plan.target].every(Number.isFinite)) return 'MISSING_PRICE';
  if (!(plan.entry > 0 && plan.stop > 0 && plan.target > 0)) return 'NON_POSITIVE_PRICE';
  const long = plan.side === 'LONG';
  if (long ? plan.stop >= plan.entry : plan.stop <= plan.entry) return 'STOP_WRONG_SIDE';
  if (long ? plan.target <= plan.entry : plan.target >= plan.entry) return 'TARGET_WRONG_SIDE';
  return null;
}

export function planAt(price: number, side: Side, distance: PlanDistance, tickOf: TickRule): Plan {
  const direction = side === 'LONG' ? 1 : -1;
  return {
    side,
    entry: snapToTick(price, tickOf),
    stop: snapToTick(price * (1 - (direction * distance.stopPct) / 100), tickOf),
    target: snapToTick(price * (1 + (direction * distance.targetPct) / 100), tickOf),
  };
}

// A new plan fits the prices on screen, as TradingView's position tool: stop and target at these shares of the pane's
// height, in the default plan's proportions (1.5 % against 3.5 %). When the room on one side of the price is short, the
// two shrink together, so that the box stays on screen without its reward growing over its risk.
const NEW_PLAN_IN_VIEW = { stop: 0.085, target: 0.2, room: 0.85 };
export function distanceInView(span: readonly [number, number] | null, price: number, side: Side): PlanDistance | null {
  if (!span || price <= 0) return null;
  const height = span[1] - span[0];
  const above = Math.max(span[1] - price, 0) * NEW_PLAN_IN_VIEW.room;
  const below = Math.max(price - span[0], 0) * NEW_PLAN_IN_VIEW.room;
  const [targetRoom, stopRoom] = side === 'LONG' ? [above, below] : [below, above];
  const [stop, target] = [NEW_PLAN_IN_VIEW.stop * height, NEW_PLAN_IN_VIEW.target * height];
  const fit = Math.min(1, stopRoom / stop, targetRoom / target);
  return fit > 0 ? { stopPct: ((stop * fit) / price) * 100, targetPct: ((target * fit) / price) * 100 } : null;
}

export function flipSide(plan: Plan, side: Side, fallback: PlanDistance, tickOf: TickRule): Plan {
  if (plan.side === side) return plan;
  const mirrored: Plan = {
    side,
    entry: plan.entry,
    stop: snapToTick(2 * plan.entry - plan.stop, tickOf),
    target: snapToTick(2 * plan.entry - plan.target, tickOf),
  };
  return planIssue(mirrored) === null ? mirrored : planAt(plan.entry, side, fallback, tickOf);
}

// The rate of a listing's currency to the base one; none for a stock in another currency, charted only, nor before
// IBKR has given it.
export const fxRate = (fxToBase: FxRates, currency: string) => (isCurrency(currency) ? fxToBase[currency] : undefined) ?? Number.NaN;
// The rates to another currency of the same set: to the euro from an account kept in pounds.
export const rebased = (fxToBase: FxRates, to: Currency): FxRates => {
  const unit = fxRate(fxToBase, to);
  return Object.fromEntries(Object.entries(fxToBase).map(([currency, rate]) => [currency, rate / unit]));
};

export const sizingFor = (
  account: Pick<Account, 'nav' | 'fxToBase'>,
  instrument: Pick<Instrument, 'currency' | 'lotSize'>,
  riskPct: number,
): Sizing => ({ riskPct, nav: account.nav, fxToBase: fxRate(account.fxToBase, instrument.currency), ...(instrument.lotSize ? { lot: instrument.lotSize } : {}) });

export function quantityFor(plan: Plan, sizing: Sizing): number {
  if (sizing.shares !== undefined) return sizing.shares;
  const riskPerShare = Math.abs(plan.entry - plan.stop) * sizing.fxToBase;
  if (!(riskPerShare > 0)) return 0;
  const lot = sizing.lot ?? 1;
  return Math.floor((sizing.nav * sizing.riskPct) / 100 / riskPerShare / lot) * lot;
}

export type Exposure = {
  qty: number;
  riskAmount: number;
  riskPct: number;
  rewardR: number;
  rewardAmount: number;
  notional: number;
  notionalPct: number;
};

// The risk is what the stop would lose from the entry: below zero, a stop moved past the entry locks a gain.
export function exposure(plan: Plan, qty: number, { nav, fxToBase }: Pick<Sizing, 'nav' | 'fxToBase'>): Exposure {
  const riskPerShare = plan.side === 'LONG' ? plan.entry - plan.stop : plan.stop - plan.entry;
  const rewardPerShare = Math.abs(plan.target - plan.entry);
  const riskAmount = qty * riskPerShare * fxToBase;
  const notional = qty * plan.entry * fxToBase;
  return {
    qty,
    riskAmount,
    riskPct: (riskAmount / nav) * 100,
    rewardR: riskPerShare > 0 ? rewardPerShare / riskPerShare : 0,
    rewardAmount: qty * rewardPerShare * fxToBase,
    notional,
    notionalPct: (notional / nav) * 100,
  };
}

export function sizePlan(plan: Plan, sizing: Sizing): Exposure | null {
  if (planIssue(plan)) return null;
  return exposure(plan, quantityFor(plan, sizing), sizing);
}

export function positionPnl(
  position: Pick<OpenPosition, 'qty' | 'avgCost' | 'currency'>,
  price: number,
  fxToBase: FxRates,
) {
  const perShare = price - position.avgCost;
  return {
    amount: perShare * position.qty * fxRate(fxToBase, position.currency),
    pct: (perShare / position.avgCost) * 100 * Math.sign(position.qty),
  };
}

// The order's stock as the account already holds it on the same side, its waiting entries with it, in % of the capital.
function samestockPct(account: Account, { symbol, side, fxToBase }: StockOfOrder): number {
  const long = side === 'LONG';
  const position = account.positions.find((p) => p.symbol === symbol && p.qty !== 0 && p.qty > 0 === long);
  const price = position && (Number.isFinite(position.marketPrice) ? position.marketPrice : position.avgCost);
  const held = position ? Math.abs(position.qty) * price! * fxToBase : 0;
  const waiting = account.orders
    .filter((o) => o.symbol === symbol && o.role === 'entry' && (o.action === 'BUY') === long)
    .reduce((sum, o) => sum + o.qty * (o.price ?? Number.NaN) * fxToBase, 0);
  return ((held + waiting) / account.nav) * 100;
}

// The stock an order is for: the size of the position it makes counts what is held of it already.
type StockOfOrder = { symbol: string; side: Side; fxToBase: number };

export function checks(e: Exposure, account: Account, { limits, nearRatio }: LimitConfig, stock?: StockOfOrder): Check[] {
  const measured: Record<LimitKind, number> = {
    TRADE_RISK_PCT: e.riskPct,
    POSITION_PCT: e.notionalPct + (stock ? samestockPct(account, stock) : 0),
    DAY_LOSS_PCT: Math.max(0, (-account.dayPnl / account.nav) * 100) + e.riskPct,
    TRADES_PER_DAY: account.tradesToday + 1,
    // As it stands before the order: IBKR's margin for the new position is not known in advance.
    MARGIN_CUSHION_PCT: account.marginCushion * 100,
  };
  return LIMIT_KINDS.map((kind) => {
    const value = measured[kind];
    const limit = limits[kind];
    const state: CheckState = FLOOR_LIMITS.has(kind)
      ? !(value >= limit) ? 'breached' : value * nearRatio <= limit ? 'near' : 'ok'
      : !(value <= limit) ? 'breached' : value >= limit * nearRatio ? 'near' : 'ok';
    return { kind, measured: value, limit, state };
  });
}

// The day's lock, when the trader turned it on: the day's loss and its trades past their limit, measured as their checks
// measure them before any new order (a measure unknown counts as past). None while the month of observation runs.
const LOCKING_KINDS: readonly LimitKind[] = ['DAY_LOSS_PCT', 'TRADES_PER_DAY'];
const NO_ORDER: Exposure = { qty: 0, riskAmount: 0, riskPct: 0, rewardR: 0, rewardAmount: 0, notional: 0, notionalPct: 0 };
export function dayLock(account: Account, config: LimitConfig): Check[] {
  if (!config.dayLock || account.observation) return [];
  return checks(NO_ORDER, account, config).filter((c) => LOCKING_KINDS.includes(c.kind) && c.state === 'breached');
}

export const breachedKinds = (results: Check[]): LimitKind[] =>
  results.filter((c) => c.state === 'breached').map((c) => c.kind);

export function evaluateOrder(plan: Plan, qty: number, account: Account, fxToBase: number, config: LimitConfig, symbol?: string) {
  const evaluated = exposure(plan, qty, { nav: account.nav, fxToBase });
  return { exposure: evaluated, checks: checks(evaluated, account, config, symbol === undefined ? undefined : { symbol, side: plan.side, fxToBase }) };
}

// The plan as its entry fills, its risk measured from there: an order at the market at the last price, a limit or a
// stop entry at its own price, the worst it fills at. Without a last price, the plan's entry.
export function measuredPlan<P extends Plan>(plan: P, orderType: OrderType, last: number | null): P {
  return orderType === 'MKT' && last !== null && last > 0 ? { ...plan, entry: last } : plan;
}

// Against the market as it stands: a stop already crossed would close the trade as soon as it opens, a stop entry
// on the wrong side of the price would fill at once, above the planned entry, with more at risk than measured, and an
// exit alone through the price would fill at once too.
export type MarketRefusal =
  | { kind: 'STOP_CROSSED' | 'STOP_ENTRY_PAST_PRICE'; side: Side; last: number }
  | { kind: 'EXIT_THROUGH_MARKET'; role: 'stop' | 'target'; last: number };
export function marketRefusal({ side, orderType, entry, stop }: Plan & { orderType: OrderType }, last: number | null): MarketRefusal | null {
  if (last === null || !(last > 0)) return null;
  const sign = side === 'LONG' ? 1 : -1;
  if (sign * (last - stop) <= 0) return { kind: 'STOP_CROSSED', side, last };
  if ((orderType === 'STP' || orderType === 'STPLMT') && sign * (entry - last) <= 0) return { kind: 'STOP_ENTRY_PAST_PRICE', side, last };
  return null;
}
