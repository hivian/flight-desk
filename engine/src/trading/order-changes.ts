import { isOnTick, tickRule } from '../../../shared/risk.ts';
import { LEVEL_COPY } from '../../../shared/copy.ts';
import { lotMessage, lotOf, type WorkingOrder } from '../../../shared/schemas.ts';
import type { OrderChange } from './decision-store.ts';
import { POSITIONS_UNKNOWN, priceChangeRefusal } from './order-guard.ts';
import { OrderRefused } from '../broker/gateway.ts';
import type { TradingDeps } from './place-order.ts';
import { messageOf } from '../../../shared/errors.ts';
import { t } from '../../../shared/text.ts';

export type OrderChangeResult =
  | { kind: 'done'; brokerOrderId?: string }
  | { kind: 'unknown_order' }
  | { kind: 'not_owned' }
  | { kind: 'off_tick'; tick: number }
  | { kind: 'refused'; reason: string }
  | { kind: 'broker_error'; reason: string };

type Deps = Pick<TradingDeps, 'gateway' | 'store' | 'now'>;
type PriceDeps = Deps & Pick<TradingDeps, 'lastPrice'>;

const refused = (reason: string) => ({ kind: 'refused', reason }) as const;
// A change or a cancel while cut off from IBKR would be dropped unseen: refused up front, as a placement is.
const OFFLINE = 'IBKR is disconnected: the request is not sent.';

// The desk's order of this id, or why there is none to act on.
function ownOrder({ gateway }: Deps, id: string): { order: WorkingOrder } | { kind: 'unknown_order' | 'not_owned' } {
  const order = gateway.account().orders.find((o) => o.id === id);
  if (!order) return { kind: 'unknown_order' };
  return order.ownedByDesk ? { order } : { kind: 'not_owned' };
}

// The broker call and its journal line: a change asked for is written whatever the broker answers.
async function apply(deps: Deps, order: WorkingOrder, change: Pick<OrderChange, 'change' | 'priceAfter'> & { qtyAfter?: number }, call: () => Promise<void>) {
  const { qtyAfter = null, ...rest } = change;
  const line = { orderId: order.id, symbol: order.symbol, role: order.role, priceBefore: order.price, qtyBefore: qtyAfter === null ? null : order.qty, qtyAfter, ...rest };
  try {
    await call();
  } catch (failure) {
    const reason = messageOf(failure);
    deps.store.recordChange({ ...line, error: reason, at: deps.now() });
    return { kind: 'broker_error', reason } as const;
  }
  deps.store.recordChange({ ...line, error: null, at: deps.now() });
  return { kind: 'done' } as const;
}

// The trader's to decide: a stop, a target, an entry, cancelled as asked, whatever it leaves. Only an order placed
// elsewhere stays out of reach, IBKR's rule.
export async function cancelOrder(deps: Deps, id: string): Promise<OrderChangeResult> {
  const found = ownOrder(deps, id);
  if ('kind' in found) return found;
  if (!deps.gateway.account().connected) return refused(OFFLINE);
  const { order } = found;
  return apply(deps, order, { change: 'cancel', priceAfter: null }, () => deps.gateway.cancelOrder(id));
}

export async function changeOrderPrice(deps: PriceDeps, id: string, price: number): Promise<OrderChangeResult> {
  const found = ownOrder(deps, id);
  if ('kind' in found) return found;
  if (!deps.gateway.account().connected) return refused(OFFLINE);
  const { order } = found;
  const instrument = deps.gateway.instruments().find((i) => i.symbol === order.symbol);
  const tick = instrument ? tickRule(instrument)(price) : null;
  if (tick !== null && !isOnTick(price, tick)) return { kind: 'off_tick', tick };
  const refusal = priceChangeRefusal(deps.gateway.account(), order, price, deps.lastPrice?.(order.symbol) ?? null);
  if (refusal) return { kind: 'refused', reason: refusal };
  const moved = await apply(deps, order, { change: 'price', priceAfter: price }, () => deps.gateway.changeOrderPrice(id, price));
  if (moved.kind !== 'done' || order.role === 'entry') return moved;
  // The desk's other stops (or targets) of the stock at the same price move with it: a stop on all the shares is two
  // orders when part of them has a target (its pair's, and one alone on the rest), one level to the trader.
  const siblings = deps.gateway.account().orders.filter((o) => o.id !== id && o.ownedByDesk && o.symbol === order.symbol && o.role === order.role && o.action === order.action && o.price === order.price);
  for (const sibling of siblings) await apply(deps, sibling, { change: 'price', priceAfter: price }, () => deps.gateway.changeOrderPrice(sibling.id, price));
  return moved;
}

// The shares of a stock held, for an exit to cover: none listed yet, or none held, is a refusal.
function heldFor(deps: Deps, symbol: string): number | Extract<OrderChangeResult, { kind: 'refused' }> {
  const account = deps.gateway.account();
  if (account.positionsKnown === false) return refused(POSITIONS_UNKNOWN);
  const held = Math.abs(account.positions.find((p) => p.symbol === symbol)?.qty ?? 0);
  return held === 0 ? refused(t('No {symbol} position: this order has nothing to cover.', { symbol })) : held;
}
// Past the position, an exit would open one the other way once filled.
const overHeld = (qty: number, held: number) => refused(t('{qty} shares, more than the {held} held: filled, the order would open a reverse position.', { qty, held }));

// A stop or a target cut to part of the position, or brought back to more of it. Never past the position: filled, it would
// open one the other way. The trader knows the rest: a target filled in full cancels its stop at IBKR (their OCA reduces
// the other order in proportion), the shares left then have none.
export async function changeOrderQty(deps: Deps, id: string, qty: number): Promise<OrderChangeResult> {
  const found = ownOrder(deps, id);
  if ('kind' in found) return found;
  if (!deps.gateway.account().connected) return refused(OFFLINE);
  const { order } = found;
  if (order.role === 'entry') return { kind: 'refused', reason: 'An entry’s quantity does not change here: cancel it and place the order again.' };
  const held = heldFor(deps, order.symbol);
  if (typeof held !== 'number') return held;
  if (qty > held) return overHeld(qty, held);
  const lot = lotOf(deps.gateway.instruments().find((i) => i.symbol === order.symbol) ?? {});
  if (lot > 1 && qty % lot !== 0) return { kind: 'refused', reason: lotMessage(order.symbol, lot) };
  if (qty === order.qty) return { kind: 'done' };
  return apply(deps, order, { change: 'qty', priceAfter: null, qtyAfter: qty }, () => deps.gateway.changeOrderQty(id, qty));
}

// Two stops (or two targets) of the desk on a stock made one: the order dropped on goes, the one it was dropped on takes
// its quantity, at its own price. The cancel first: a second with shares under no stop rather than one with stops for
// more than the position, which would open one the other way if they went off.
export async function mergeOrders(deps: Deps, fromId: string, intoId: string): Promise<OrderChangeResult> {
  if (fromId === intoId) return { kind: 'refused', reason: 'An order cannot be merged with itself.' };
  const fromFound = ownOrder(deps, fromId);
  if ('kind' in fromFound) return fromFound;
  const intoFound = ownOrder(deps, intoId);
  if ('kind' in intoFound) return intoFound;
  const { order: from } = fromFound;
  const { order: into } = intoFound;
  if (from.role === 'entry' || from.role !== into.role || from.symbol !== into.symbol || from.action !== into.action) {
    return { kind: 'refused', reason: 'Only two stops, or two targets, on the same symbol and side can be merged.' };
  }
  const held = heldFor(deps, into.symbol);
  if (typeof held !== 'number') return held;
  const qty = from.qty + into.qty;
  if (qty > held) return overHeld(qty, held);
  const cancelled = await cancelOrder(deps, fromId);
  if (cancelled.kind !== 'done') return cancelled;
  const grown = await changeOrderQty(deps, intoId, qty);
  if (grown.kind !== 'done') {
    const why = 'reason' in grown ? grown.reason : grown.kind;
    return { kind: 'broker_error', reason: t('Order of {from} cancelled, but the other was not raised to {qty} shares ({why}): {from} shares are without {what}.', { from: from.qty, qty, why, what: LEVEL_COPY[from.role].object }) };
  }
  return { kind: 'done' };
}

// The position closed at the market, its stop and target with it. Refused
// where it could leave an order behind to open a position (one placed outside the desk, which the desk cannot cancel, or
// an entry still filling), or fill at an unknown price (no live price).
export async function closePosition(deps: Deps & Pick<TradingDeps, 'lastPrice'>, symbol: string): Promise<OrderChangeResult> {
  const account = deps.gateway.account();
  if (!account.connected) return refused('IBKR is disconnected: the position is not closed.');
  if (account.positionsKnown === false) return refused(POSITIONS_UNKNOWN);
  if (!account.positions.some((p) => p.symbol === symbol && p.qty !== 0)) return refused(t('No open {symbol} position.', { symbol }));
  const orders = account.orders.filter((o) => o.symbol === symbol);
  if (orders.some((o) => !o.ownedByDesk)) {
    return refused(t('Orders on {symbol} were placed outside the desk (TWS, mobile): close from the tool that placed them, or they would outlive the position.', { symbol }));
  }
  if (orders.some((o) => o.role === 'entry')) return refused(t('An entry on {symbol} is still waiting: cancel it first, the close only covers the position held.', { symbol }));
  const instrument = deps.gateway.instruments().find((i) => i.symbol === symbol);
  const last = deps.lastPrice?.(symbol) ?? null;
  if (!instrument || last === null || instrument.quotes === 'delayed') {
    return refused('Closing at market needs a real-time price less than a minute old, and IBKR gives none (market closed, delayed quotes).');
  }
  try {
    const { brokerOrderId } = await deps.gateway.closePosition(symbol);
    return { kind: 'done', brokerOrderId };
  } catch (failure) {
    return failure instanceof OrderRefused ? refused(failure.message) : { kind: 'broker_error', reason: messageOf(failure) };
  }
}
