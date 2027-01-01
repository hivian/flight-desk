import { messageOf } from '../../../shared/errors.ts';
import { deskDay } from '../../../shared/time.ts';
import { againstPosition, livePrice } from '../../../shared/orders.ts';
import { dayLock, evaluateOrder, fxRate, isOnTick, marketRefusal, measuredPlan, planIssue, tickRule, type MarketRefusal, type PlanIssue } from '../../../shared/risk.ts';
import {
  accountChoice,
  chartOnly,
  lotOf,
  PLAN_LEVELS,
  type Account,
  type AccountChoice,
  type BrokerAccount,
  type Check,
  type Instrument,
  type ListingCurrency,
  type LimitConfig,
  type ObservationWindow,
  type OrderPlaced,
  type ParsedOrderRequest,
  type PlanLevel,
  type OrderType, hasExtendedHours } from '../../../shared/schemas.ts';
import { OrderRefused, type BrokerGateway, type PlacedOrder } from '../broker/gateway.ts';
import { accountView } from './account-view.ts';
import { canonicalOrder, type DecisionStore } from './decision-store.ts';
import { t } from '../../../shared/text.ts';

type InvalidOrder =
  | { issue: PlanIssue }
  | { issue: 'UNKNOWN_SYMBOL'; symbol: string }
  | { issue: 'CHART_ONLY'; symbol: string }
  | { issue: 'OFF_TICK'; level: PlanLevel; tick: number }
  // A quantity that is no whole number of the stock's lots (Hong Kong's board lots): the exchange refuses it.
  | { issue: 'ODD_LOT'; symbol: string; lot: number }
  // A stop or a target attached to an order that closes a position: filled, they would open one the other way.
  | { issue: 'LEGS_ON_EXIT' }
  // IBKR's rules on a cryptocurrency: no stop order, no legs, a market buy for an amount.
  | { issue: 'CRYPTO_ORDER_TYPE' }
  | { issue: 'CRYPTO_LEGS' }
  | { issue: 'CRYPTO_AMOUNT' }
  // A bracket against the shares held: it would reverse the position under its own stop and target.
  | { issue: 'AGAINST_POSITION'; symbol: string; held: number };

export type PlaceOrderResult =
  | ({ kind: 'invalid' } & InvalidOrder)
  | { kind: 'conflict' }
  | { kind: 'wrong_account'; ordered: AccountChoice }
  | { kind: 'stale' }
  | { kind: 'offline' }
  | { kind: 'positions_unknown' }
  | { kind: 'market'; refusal: MarketRefusal }
  | { kind: 'no_price'; orderType: Exclude<OrderType, 'LMT'> }
  | { kind: 'cap'; notional: number; cap: number; currency: ListingCurrency }
  // The day's lock: the day's loss or its trades past their limit, and the trader asked that it stop new orders.
  | { kind: 'locked'; reached: Check[] }
  | ({ kind: 'placed' } & OrderPlaced)
  | { kind: 'refused'; reason: string; journalError: string | null }
  | { kind: 'broker_error'; reason: string; journalError: string | null }
  // A market order for the whole position, handled as a close: refused before anything left, or not confirmed after.
  | { kind: 'exit_refused'; reason: string }
  | { kind: 'exit_unconfirmed'; reason: string }
  // An exit added to a lone one: the pair was not taken; the lone exit put back, or not.
  | { kind: 'pair_failed'; reason: string; what: string; price: number; restored: boolean }
  // The pair placed, but not the rest of the bigger exit alone: those shares are without it.
  | { kind: 'rest_failed'; reason: string; what: string; price: number; qty: number };

export type TradingDeps = {
  gateway: BrokerGateway;
  store: DecisionStore;
  // The window of observation in force: the limits are measured and kept with the order, none blocks it, the day's lock
  // neither.
  observing?: () => ObservationWindow | null;
  // The day's P&L from the desk's midnight, which the day's loss is measured on; unset, IBKR's daily.
  dayPnl?: (account: BrokerAccount, day: string) => number;
  limitConfig: LimitConfig;
  now: () => number;
  // The stock's last price as the broker sent it within the last minute; null before the first one or once stale.
  lastPrice?: (symbol: string) => number | null;
  // The most one order may commit, in the base currency, whatever the limits say: a stop set a tick from the entry
  // sizes an order the account was never meant to hold. Unset, no cap.
  maxOrderValue?: number | null;
  // The broker's id of a fill of the desk's order with this reference, any day; undefined while none.
  filledBy?: (orderRef: string) => string | undefined;
};

function attempt(write: () => void): string | null {
  try {
    write();
    return null;
  } catch (failure) {
    return messageOf(failure);
  }
}

// What every order of the desk, a bracket or one alone, is held to before anything else: the account it was prepared
// on, a stock the desk knows and trades, prices on the tick, the link, the positions listed. The
// first refusal, or the instrument and the account to go on with.
type OrderGuard = { kind: 'ok'; instrument: Instrument; account: Account };
export function guardOrder(
  deps: TradingDeps,
  order: { mode: AccountChoice; symbol: string; qty?: number },
  prices: readonly { level: PlanLevel; price: number | null }[],
): Exclude<PlaceOrderResult, { kind: 'placed' }> | OrderGuard {
  const { gateway, now } = deps;
  // Prepared on another account (a page left open, an order to resend kept across a switch): it never goes.
  if (order.mode !== accountChoice(gateway.account())) return { kind: 'wrong_account', ordered: order.mode };
  const instrument = gateway.instruments().find((i) => i.symbol === order.symbol);
  if (!instrument) return { kind: 'invalid', issue: 'UNKNOWN_SYMBOL', symbol: order.symbol };
  if (chartOnly(order.symbol)) return { kind: 'invalid', issue: 'CHART_ONLY', symbol: order.symbol };
  const tickOf = tickRule(instrument);
  const offTick = prices.find(({ price }) => price !== null && !isOnTick(price, tickOf(price)));
  if (offTick) return { kind: 'invalid', issue: 'OFF_TICK', level: offTick.level, tick: tickOf(offTick.price!) };
  const lot = lotOf(instrument);
  if (lot > 1 && order.qty !== undefined && order.qty % lot !== 0) return { kind: 'invalid', issue: 'ODD_LOT', symbol: order.symbol, lot };
  const account = accountView(deps, now());
  if (!account.connected) return { kind: 'offline' };
  // Before IBKR lists the positions, the size of one already held is not known.
  if (account.positionsKnown === false) return { kind: 'positions_unknown' };
  return { kind: 'ok', instrument, account };
}

// The broker's answer to a placement as the desk tells it: refused for good (it is not at the broker, unlike a lost
// answer), or not confirmed. `failed` writes the journal when it exists.
export async function sendToBroker(
  place: () => Promise<PlacedOrder>,
  failed: (reason: string) => string | null = () => null,
): Promise<PlacedOrder | Extract<PlaceOrderResult, { kind: 'refused' | 'broker_error' }>> {
  try {
    return await place();
  } catch (failure) {
    const reason = messageOf(failure);
    const journalError = failed(reason);
    if (failure instanceof OrderRefused) return { kind: 'refused', reason, journalError };
    return { kind: 'broker_error', reason, journalError };
  }
}

export async function placeOrder(deps: TradingDeps, order: ParsedOrderRequest): Promise<PlaceOrderResult> {
  const { gateway, store, limitConfig, now } = deps;
  if (order.mode !== accountChoice(gateway.account())) return { kind: 'wrong_account', ordered: order.mode };
  const issue = planIssue(order);
  if (issue) return { kind: 'invalid', issue };

  // The guards first, for a resend as for a new order: a resend whose first attempt never reached IBKR would place a new
  // bracket.
  const guard = guardOrder(deps, order, PLAN_LEVELS.map((level) => ({ level, price: order[level] })));
  if (guard.kind !== 'ok') return guard;
  const { instrument, account } = guard;
  const held = account.positions.find((p) => p.symbol === order.symbol)?.qty ?? 0;
  if (againstPosition(held, order.side)) return { kind: 'invalid', issue: 'AGAINST_POSITION', symbol: order.symbol, held };

  const request = canonicalOrder(order);
  const stored = store.find(order.clientOrderId);
  if (stored && stored.request !== request) return { kind: 'conflict' };
  const alreadyPlaced = stored && store.placedBrokerOrderId(order.clientOrderId);
  if (stored && alreadyPlaced) {
    return { kind: 'placed', brokerOrderId: alreadyPlaced, checks: stored.checks, replayed: true };
  }

  if (stored) {
    // A fill of it is proof it left, whatever IBKR still lists: it is not placed again.
    const filled = deps.filledBy?.(order.clientOrderId);
    if (filled) {
      const journalError = attempt(() => store.recordPlaced(order.clientOrderId, filled, now()));
      return { kind: 'placed', brokerOrderId: filled, checks: stored.checks, replayed: true, ...(journalError ? { journalWarning: journalError } : {}) };
    }
    // IBKR lists the day's orders and fills only: a day later, a resend could no longer tell it left.
    if (deskDay(stored.submittedAt) !== deskDay(now())) return { kind: 'stale' };
  }
  // A new trade, once the day is lost and the lock on; a resend was judged at its first attempt, and counts among the
  // day's trades itself.
  const reached = stored ? [] : dayLock(account, limitConfig);
  if (reached.length > 0) return { kind: 'locked', reached };

  // A resend is measured again against the market and the cap, as the price may have run since the first attempt; the
  // limits counting trades stay as they were checked then.
  // An order at the market, or a stop entry, fills at the market's price: without it now and in real time (delayed 15
  // min, yesterday's close, none), neither its risk nor a stop entry already past the price can be told.
  const last = livePrice(instrument, deps.lastPrice?.(order.symbol) ?? null);
  if (order.orderType !== 'LMT' && last === null) return { kind: 'no_price', orderType: order.orderType };
  const refusal = marketRefusal(order, last);
  if (refusal) return { kind: 'market', refusal };
  // A market order fills at the market, not at the plan's entry: its risk is measured from the last price. A trailing
  // stop's from its first level, the stop price.
  const measured = measuredPlan(order, order.orderType, last);
  const evaluated = evaluateOrder(measured, order.qty, account, fxRate(account.fxToBase, instrument.currency), limitConfig, order.symbol);
  const cap = deps.maxOrderValue;
  if (cap != null && !(evaluated.exposure.notional <= cap)) {
    return { kind: 'cap', notional: evaluated.exposure.notional, cap, currency: account.baseCurrency };
  }
  // The limits warn, none blocks (the day's lock aside, above): measured once, they are kept with the order.
  const checks: Check[] = stored ? stored.checks : evaluated.checks;
  if (!stored) store.insert({ clientOrderId: order.clientOrderId, request, checks, mode: account.mode, submittedAt: now() });

  const { clientOrderId, side, symbol, orderType, qty, entry, stop, target, tif, trail } = order;
  // Outside regular hours on a US stock only: elsewhere IBKR has no such hours.
  const outsideRth = order.outsideRth && hasExtendedHours(instrument);
  const placed = await sendToBroker(
    () => gateway.placeBracket({ side, symbol, orderType, qty, entry, stop, target, ref: clientOrderId, outsideRth, tif, trail }),
    (reason) => attempt(() => store.recordFailed(clientOrderId, reason, now())),
  );
  if ('kind' in placed) return placed;
  const journalError = attempt(() => store.recordPlaced(clientOrderId, placed.brokerOrderId, now()));
  return {
    kind: 'placed',
    brokerOrderId: placed.brokerOrderId,
    checks,
    replayed: false,
    ...(journalError ? { journalWarning: t('Order placed, but not written to the journal: {error}', { error: journalError }) } : {}),
  };
}
