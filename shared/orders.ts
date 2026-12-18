import type { Instrument, OrderType, PlanLevel, Side, WorkingOrder } from './schemas.ts';

// What one order does to the stock's position, the same rule for the engine, the page and the simulated broker.

export type OrderAction = 'BUY' | 'SELL';

export const sideOf = (action: OrderAction): Side => (action === 'BUY' ? 'LONG' : 'SHORT');
export const actionOf = (side: Side): OrderAction => (side === 'LONG' ? 'BUY' : 'SELL');
// A bracket's leg: the entry goes the position's way, the stop and the target the other.
export const legAction = (side: Side, role: 'entry' | 'stop' | 'target'): OrderAction => ((side === 'LONG') === (role === 'entry') ? 'BUY' : 'SELL');

// Against a position held, an order the other way closes it, in part or in full; any other opens or adds to one.
// With `qty`, an order past the position is no close: filled, the rest would open one the other way.
export function closesPosition(held: number, action: OrderAction, qty?: number): boolean {
  if (held === 0 || (held > 0) !== (action === 'SELL')) return false;
  return qty === undefined || qty <= Math.abs(held);
}

// The role an order alone plays on the chart and in the lists: an entry when it opens, else a stop or a target by
// its type (a market order against a position is a target: it exits at once).
export const exitRole = (orderType: OrderType): Exclude<PlanLevel, 'entry'> => (orderType === 'STP' || orderType === 'STPLMT' ? 'stop' : 'target');
export const roleOf = (held: number, action: OrderAction, orderType: OrderType): PlanLevel => (closesPosition(held, action) ? exitRole(orderType) : 'entry');

// The shares a stock's working exits would sell (or buy back) if they all went off: a pair's stop and target count once
// (their OCA group), an exit alone counts in full. IBKR counts them so with a new exit, and past the position refuses the
// lot as a short sale on a stock it cannot lend.
export function workingExits(orders: readonly Pick<WorkingOrder, 'symbol' | 'action' | 'role' | 'qty' | 'bracket'>[], symbol: string, action: OrderAction): number {
  const byBracket = new Map<string, number>();
  let alone = 0;
  for (const order of orders) {
    if (order.symbol !== symbol || order.action !== action || order.role === 'entry') continue;
    if (order.bracket === null) alone += order.qty;
    else byBracket.set(order.bracket, Math.max(byBracket.get(order.bracket) ?? 0, order.qty));
  }
  return alone + [...byBracket.values()].reduce((sum, qty) => sum + qty, 0);
}

// The exits on their own among a stock's: in no pair, or the last of their bracket (its other leg cancelled or filled).
export const loneExits = <T extends Pick<WorkingOrder, 'bracket'>>(exits: readonly T[]): T[] =>
  exits.filter((o) => o.bracket === null || !exits.some((other) => other !== o && other.bracket === o.bracket));

// An exit added to a position with one exit alone of the other role (a stop for a target, a target for a stop) is paired
// with it: the pair takes the smaller size, the rest of the bigger one stays alone, a tranche of its own. What the exits
// would then sell: the pair once, the rest, the others as they are.
export const exposureWithPair = (working: number, lone: number, qty: number): number => working - lone + Math.max(lone, qty);

// The last price when it can be acted on: within the minute, positive, and not IBKR's delayed feed. Null otherwise:
// an order at the market or a stop placed against it would go blind.
export function livePrice(instrument: Pick<Instrument, 'quotes'>, last: number | null): number | null {
  return last !== null && last > 0 && instrument.quotes !== 'delayed' ? last : null;
}

// A bracket whose side goes against the shares held would reverse the position, the held one's stop and target still
// working against the new side: the desk refuses it. Closing is the simple order's job, at the market.
export const againstPosition = (held: number, side: Side): boolean => held !== 0 && (held > 0) === (side === 'SHORT');

// A stop entry already past the price leaves at the market at once: a buy stop must sit above it, a sell stop below.
export const stopPastPrice = (side: Side, stop: number, last: number): boolean => (side === 'LONG' ? 1 : -1) * (stop - last) <= 0;

// An exit the market would fill at once: a stop on the wrong side of the price, or a limit through it. The desk does
// not place what the trader could not have meant: a close at the market is its own order type.
export function exitThroughMarket(role: Exclude<PlanLevel, 'entry'>, action: OrderAction, price: number, last: number): boolean {
  // Selling to close a long: the stop sits below the price, the target above; buying back a short, the reverse.
  const sign = action === 'SELL' ? 1 : -1;
  return role === 'stop' ? sign * (price - last) >= 0 : sign * (price - last) <= 0;
}

// What a fill does to the shares held and their average cost: adding to a position (or opening one) averages the cost
// in; reducing it keeps the cost; going through it opens the other way at the fill's price. The one rule for the
// simulated broker and the lab's ledger.
export type Held = { qty: number; avgCost: number };
export function applyFill(held: Held, signedQty: number, price: number): Held {
  const qty = held.qty + signedQty;
  if (qty === 0) return { qty: 0, avgCost: 0 };
  const adding = held.qty === 0 || Math.sign(held.qty) === Math.sign(signedQty);
  const avgCost = adding ? (held.qty * held.avgCost + signedQty * price) / qty : Math.sign(qty) === Math.sign(held.qty) ? held.avgCost : price;
  return { qty, avgCost };
}

// A stop or a target attached to an entry: the stop on the losing side of the fill, the target on the winning one.
export const legIssue = (side: Side, fillsAt: number, legs: { stop: number | null; target: number | null }): 'STOP_WRONG_SIDE' | 'TARGET_WRONG_SIDE' | null => {
  const sign = side === 'LONG' ? 1 : -1;
  if (legs.stop !== null && !(sign * (fillsAt - legs.stop) > 0)) return 'STOP_WRONG_SIDE';
  if (legs.target !== null && !(sign * (legs.target - fillsAt) > 0)) return 'TARGET_WRONG_SIDE';
  return null;
};
