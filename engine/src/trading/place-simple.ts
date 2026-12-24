import { t } from '../../../shared/i18n.ts';
import { closesPosition, exitRole, exitThroughMarket, exposureWithPair, legIssue, livePrice, loneExits, sideOf, stopPastPrice, workingExits } from '../../../shared/orders.ts';
import { isCryptoSymbol, type SimpleOrderRequest, hasExtendedHours } from '../../../shared/schemas.ts';
import { dayLock, fxRate } from '../../../shared/risk.ts';
import { guardOrder, sendToBroker, type PlaceOrderResult, type TradingDeps } from './place-order.ts';
import { closePosition } from './order-changes.ts';

// An order alone, outside any plan (a stop or a target added to a position afterwards, or an entry with its stop and
// target ticked, each optional): no decision, no limits but the day's lock on an entry, no journal of its own; IBKR keeps it under its reference, and its fills come back as any other. The guards of the
// account still hold: the account it was prepared on, the link, a stop already past the price, the
// cap per order for one that does not close a position. At the market, it needs a live price.
// ponytail: idempotent through IBKR alone (open orders, the day's fills): a resend another day of one filled since
// would place it again. Journal it as the brackets are if resends across days ever matter.
export async function placeSimpleOrder(deps: TradingDeps, order: SimpleOrderRequest): Promise<PlaceOrderResult> {
  const { gateway } = deps;
  const guard = guardOrder(deps, order, [
    { level: 'entry', price: order.price },
    { level: 'stop', price: order.stop },
    { level: 'target', price: order.target },
  ]);
  if (guard.kind !== 'ok') return guard;
  const { instrument, account } = guard;
  const side = sideOf(order.action);
  // A cryptocurrency, under IBKR's rules: no stop order, no legs, a market buy for an amount.
  if (isCryptoSymbol(order.symbol)) {
    if (order.orderType === 'STP' || order.orderType === 'STPLMT') return { kind: 'invalid', issue: 'CRYPTO_ORDER_TYPE' };
    if (order.stop !== null || order.target !== null) return { kind: 'invalid', issue: 'CRYPTO_LEGS' };
    if (order.action === 'BUY' && order.orderType === 'MKT' && order.cashQty === null) return { kind: 'invalid', issue: 'CRYPTO_AMOUNT' };
  }
  // A stop, or an order at the market, leaves at the market's price: it needs the price now and in real time.
  const last = livePrice(instrument, deps.lastPrice?.(order.symbol) ?? null);
  if (order.orderType !== 'LMT' && last === null) return { kind: 'no_price', orderType: order.orderType };
  const held = account.positions.find((p) => p.symbol === order.symbol)?.qty ?? 0;
  const closes = closesPosition(held, order.action, order.qty);
  // The day's lock holds what opens or adds to a position; an exit always leaves.
  const reached = closes ? [] : dayLock(account, deps.limitConfig);
  if (reached.length > 0) return { kind: 'locked', reached };
  if (order.price !== null && last !== null) {
    // An entry stop already past the price, or an exit the market would fill at once: not what the trader meant.
    if (!closes && (order.orderType === 'STP' || order.orderType === 'STPLMT') && stopPastPrice(side, order.price, last)) return { kind: 'market', refusal: { kind: 'STOP_ENTRY_PAST_PRICE', side, last } };
    if (closes && order.orderType !== 'MKT' && exitThroughMarket(exitRole(order.orderType), order.action, order.price, last)) {
      return { kind: 'market', refusal: { kind: 'EXIT_THROUGH_MARKET', role: exitRole(order.orderType), last } };
    }
  }
  // Its stop under the price it fills at, its target above (the other way for a sale); at the market, the last price.
  if (order.stop !== null || order.target !== null) {
    if (closes) return { kind: 'invalid', issue: 'LEGS_ON_EXIT' };
    const issue = legIssue(side, order.price ?? last ?? Number.NaN, order);
    if (issue) return { kind: 'invalid', issue };
  }
  const notional = (order.cashQty ?? order.qty * (order.price ?? last ?? Number.NaN)) * fxRate(account.fxToBase, instrument.currency);
  const cap = deps.maxOrderValue;
  if (!closes && cap != null && !(notional <= cap)) return { kind: 'cap', notional, cap, currency: account.baseCurrency };

  const { symbol, action, orderType, price, qty, cashQty, stop, target, clientOrderId, limitPrice, trail } = order;
  // The time in force asked holds for an entry; an exit stays until cancelled: a position's protection never lapses.
  const tif = closes ? undefined : order.tif;
  // Outside regular hours on a US stock only: elsewhere IBKR has no such hours.
  const outsideRth = order.outsideRth && hasExtendedHours(instrument);
  // IBKR counts the desk's working exits with a new one as shares to sell, and on a stock it cannot lend refuses the
  // lot as a short sale (ANT, 19 Nov. 2026). So a market order for the whole position is the close itself, one path:
  // its exits cancelled (the stop last), the position read again, the close sized to it and confirmed by its fills.
  // Never a resend: a close that filled must not go twice.
  if (closes && orderType === 'MKT' && qty === Math.abs(held)) {
    const closed = await closePosition(deps, symbol);
    if (closed.kind === 'done') return { kind: 'placed', brokerOrderId: closed.brokerOrderId ?? `close-${symbol}`, checks: [], replayed: false };
    if (closed.kind === 'broker_error') return { kind: 'exit_unconfirmed', reason: closed.reason };
    return { kind: 'exit_refused', reason: 'reason' in closed ? closed.reason : closed.kind };
  }
  // IBKR counts the desk's working exits with a new one as shares to sell: past the position, it refuses the lot as a
  // short sale on a stock it cannot lend, and filled one after the other they would open a position the other way.
  const exits = closes ? account.orders.filter((o) => o.symbol === symbol && o.ownedByDesk && o.role !== 'entry' && o.action === action) : [];
  const working = workingExits(exits, symbol, action);
  // An exit added to a position with one exit alone of the other role (a stop, or a target, in no pair) is paired with
  // it, in one OCA group: the one filled takes the other with it. Of two sizes, the pair takes the smaller and the rest
  // of the bigger one is placed alone at its price, a tranche of its own. So a target on part of the position and a
  // stop on all of it: the target filled, its stop of the same size goes, the stop on the rest stays, all of it at IBKR
  // (SPCX, 23 Nov. 2026; IBKR's own « reduce » OCA cancels the whole sibling once a leg fills in full). The lone exit is
  // cancelled and placed again within the pair. The pair not taken, the lone exit is put back as it was; the trader
  // hears which of the two happened.
  const alone = loneExits(exits);
  const lone = alone.length === 1 && orderType !== 'MKT' && price !== null && alone[0]!.role !== exitRole(orderType) && alone[0]!.price !== null ? alone[0]! : null;
  // Sent again under its key (an answer lost, a retry): what was placed is found, nothing is touched twice. The
  // placements see it on their own; the count of the exits, which would count it, and the pairing, which cancels first,
  // must see it before.
  const earlier = closes && orderType !== 'MKT' && working > 0 ? await gateway.placedUnder(clientOrderId).catch(() => null) : null;
  if (earlier) return { kind: 'placed', brokerOrderId: earlier.brokerOrderId, checks: [], replayed: true };
  if (closes && orderType !== 'MKT' && (lone ? exposureWithPair(working, lone.qty, qty) : working + qty) > Math.abs(held)) {
    return { kind: 'refused', reason: t('Ton stop ou ton objectif couvre déjà {working} actions : avec cet ordre de {qty}, ce serait plus que les {held} détenues. Annule d’abord le stop ou l’objectif.', { working, qty, held: Math.abs(held) }), journalError: null };
  }
  if (lone && price !== null) {
    const cancelled = await sendToBroker(async () => {
      await gateway.cancelOrder(lone.id);
      return { brokerOrderId: lone.id };
    });
    if ('kind' in cancelled) return cancelled;
    const pair = { symbol, action, qty: Math.min(qty, lone.qty), ref: clientOrderId, outsideRth, stopLimit: orderType === 'STPLMT' ? limitPrice : null, stop: orderType === 'LMT' ? lone.price! : price, target: orderType === 'LMT' ? price : lone.price!, trail: orderType === 'LMT' ? lone.trail : trail };
    const paired = await sendToBroker(() => gateway.placeExitPair(pair));
    if ('kind' in paired) {
      const restored = await sendToBroker(() => gateway.placeSingle({ symbol, action, orderType: lone.role === 'stop' ? 'STP' : 'LMT', price: lone.price, qty: lone.qty, ref: `${clientOrderId}:restore`, outsideRth, trail: lone.trail }));
      return { kind: 'pair_failed', reason: paired.reason, what: lone.role, price: lone.price!, restored: !('kind' in restored) };
    }
    // A trailing stop keeps trailing, in the pair and in the rest alone.
    const rest = qty > lone.qty ? { role: exitRole(orderType), price, qty: qty - lone.qty, trail } : { role: lone.role, price: lone.price!, qty: lone.qty - qty, trail: lone.trail };
    if (rest.qty > 0) {
      const restPlaced = await sendToBroker(() => gateway.placeSingle({ symbol, action, orderType: rest.role === 'stop' ? 'STP' : 'LMT', price: rest.price, qty: rest.qty, ref: `${clientOrderId}:rest`, outsideRth, trail: rest.trail }));
      if ('kind' in restPlaced) return { kind: 'rest_failed', reason: restPlaced.reason, what: rest.role, price: rest.price, qty: rest.qty };
    }
    return { kind: 'placed', brokerOrderId: paired.brokerOrderId, checks: [], replayed: false };
  }
  const placed = await sendToBroker(() => gateway.placeSingle({ symbol, action, orderType, price, qty, cashQty, stop, target, ref: clientOrderId, outsideRth, limitPrice, tif, trail }));
  if ('kind' in placed) return placed;
  // A market exit of part of the position: its exits cut to what is left at once, not a minute later by the fitter.
  // The pairs keep their size first (a pair sells once), the exits alone take what room is left; none past it.
  if (closes && orderType === 'MKT' && qty < Math.abs(held)) {
    let room = Math.abs(held) - qty;
    const fit = async (exit: (typeof exits)[number], size: number) => {
      if (exit.qty <= size) return;
      await (size === 0 ? gateway.cancelOrder(exit.id) : gateway.changeOrderQty(exit.id, size)).catch(() => undefined);
    };
    const pairs = new Map<string, number>();
    for (const exit of exits) if (exit.bracket !== null) pairs.set(exit.bracket, Math.max(pairs.get(exit.bracket) ?? 0, exit.qty));
    for (const [bracket, size] of pairs) {
      const kept = Math.min(size, room);
      room -= kept;
      for (const exit of exits.filter((o) => o.bracket === bracket)) await fit(exit, kept);
    }
    for (const exit of exits.filter((o) => o.bracket === null)) {
      const kept = Math.min(exit.qty, room);
      room -= kept;
      await fit(exit, kept);
    }
  }
  return { kind: 'placed', brokerOrderId: placed.brokerOrderId, checks: [], replayed: false };
}
