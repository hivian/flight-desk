import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { accountMovedRefusal, againstPositionMessage, chartOnlyMessage, CRYPTO_RULES, dayLockMessage, LEVEL_COPY, marketRefusalMessage, MODE_COPY, offTickMessage, planIssueMessage } from '../../../shared/copy.ts';
import { formatMoney, formatQuote } from '../../../shared/format.ts';
import { sideOf } from '../../../shared/orders.ts';
import { ACCOUNT_CHOICES, accountChoice, AnyOrderRequest, LimitChange, lotMessage, ObservationStart, OrderChange, OrderMerge, type ApiErrorBody, type LiveOutage, type OrderPlaced, type Side, type PlanLevel } from '../../../shared/schemas.ts';
import { ACCOUNT_HEADER, API, STREAM_EVENT } from '../../../shared/api.ts';
import type { QuoteFeed } from '../broker/quote-feed.ts';
import type { Desk } from '../desk.ts';
import { BEHIND_FAILED, parsed, type LiveFeed } from '../http.ts';
import { cancelOrder, changeOrderPrice, changeOrderQty, closePosition, mergeOrders, type OrderChangeResult } from './order-changes.ts';
import { placeOrder, type PlaceOrderResult } from './place-order.ts';
import { placeSimpleOrder } from './place-simple.ts';
import { POSITIONS_UNKNOWN } from './order-guard.ts';
import { t } from '../../../shared/text.ts';

export const STATUS: Record<PlaceOrderResult['kind'], number> = {
  invalid: 400,
  conflict: 422,
  wrong_account: 409,
  stale: 409,
  offline: 409,
  positions_unknown: 409,
  market: 409,
  no_price: 409,
  cap: 409,
  locked: 409,
  placed: 200,
  refused: 409,
  broker_error: BEHIND_FAILED,
  exit_refused: 409,
  exit_unconfirmed: BEHIND_FAILED,
  pair_failed: BEHIND_FAILED,
  rest_failed: BEHIND_FAILED,
};

// simulated: the order went to the Simulation, not to IBKR; its refusals say so.
export function orderResponse(result: PlaceOrderResult, side: Side, simulated = false): OrderPlaced | ApiErrorBody {
  switch (result.kind) {
    case 'placed': {
      const { kind: _kind, ...placed } = result;
      return placed;
    }
    case 'conflict':
      return { error: 'This submission key already served another order.' };
    case 'wrong_account':
      return {
        error: t('Order not sent: it was prepared on another account ({account}). Switch back to it to resend the order, or drop it.', { account: MODE_COPY[result.ordered].account.toLowerCase() }),
      };
    case 'stale':
      return {
        error: 'Order from another day, not resent: IBKR can no longer say whether it was already sent. Check in IBKR (TWS, mobile) whether it filled, then drop it.',
      };
    case 'offline':
      return { error: 'IBKR is disconnected: the order was not sent.' };
    case 'positions_unknown':
      return { error: POSITIONS_UNKNOWN };
    case 'market':
      return { error: `${marketRefusalMessage(result.refusal)} The order was not sent.` };
    case 'no_price':
      return {
        error: simulated
          ? t('{what} needs a price, and the Simulation has none for this stock (Alpaca quotes US stocks only): the order was not sent.', { what: result.orderType === 'MKT' ? 'A market order' : 'A stop entry' })
          : t('{what} needs a real-time price less than a minute old, and IBKR gives none (market closed, delayed quotes or no trade on the stock). The order was not sent: use a limit order.', { what: result.orderType === 'MKT' ? 'A market order' : 'A stop entry' }),
      };
    case 'cap':
      return {
        error: t('This order would commit {notional}, beyond the cap of {cap} per order. Widen the stop or lower the risk.', { notional: formatMoney(result.notional, result.currency), cap: formatMoney(result.cap, result.currency) }),
      };
    case 'locked':
      return { error: dayLockMessage(result.reached)! };
    case 'refused':
      return {
        error: `${simulated ? t('The Simulation refused the order ({reason}): it was not sent.', { reason: result.reason }) : t('IBKR refused the order ({reason}): it was not sent.', { reason: result.reason })}${result.journalError ? ` ${t('Journal write failed: {error}', { error: result.journalError })}` : ''}`,
        notPlaced: true,
      };
    case 'exit_refused':
      return { error: result.reason, notPlaced: true };
    case 'exit_unconfirmed':
      return { error: t('Closing not confirmed ({reason}): check the position and its orders before any new order.', { reason: result.reason }) };
    case 'pair_failed':
      return {
        error: result.restored
          ? t('The stop and target could not be placed together ({reason}). {what} alone is back in place, at {price}; nothing else was sent.', { reason: result.reason, what: LEVEL_COPY[result.what as PlanLevel].subject, price: formatQuote(result.price) })
          : t('The stop and target could not be placed together ({reason}). {what} could not be put back: the position is unprotected, place a new stop.', { reason: result.reason, what: LEVEL_COPY[result.what as PlanLevel].subject }),
        notPlaced: true,
      };
    case 'rest_failed':
      return {
        error: t('The stop and target are placed together. {what} is missing on the other {qty} shares ({reason}): place it again at {price}.', { what: LEVEL_COPY[result.what as PlanLevel].subject, qty: result.qty, reason: result.reason, price: formatQuote(result.price) }),
        notPlaced: false,
      };
    case 'broker_error':
      return {
        error: `${t('The broker did not confirm the order ({reason}). It may have been sent: resend the same order, it will not be placed twice.', { reason: result.reason })}${
          result.journalError ? ` ${t('Journal write failed: {error}', { error: result.journalError })}` : ''
        }`,
      };
    case 'invalid':
      switch (result.issue) {
        case 'UNKNOWN_SYMBOL':
          return { error: t('Unknown symbol: {symbol}.', { symbol: result.symbol }) };
        case 'CHART_ONLY':
          return { error: chartOnlyMessage(result.symbol) };
        case 'OFF_TICK':
          return { error: offTickMessage(result.level, result.tick) };
        case 'ODD_LOT':
          return { error: lotMessage(result.symbol, result.lot) };
        case 'AGAINST_POSITION':
          return { error: againstPositionMessage(result.symbol, result.held) };
        case 'LEGS_ON_EXIT':
          return { error: 'An order that closes the position takes no stop or target: they would open one the other way.' };
        case 'CRYPTO_ORDER_TYPE':
          return { error: CRYPTO_RULES.orderType };
        case 'CRYPTO_LEGS':
          return { error: CRYPTO_RULES.legs };
        case 'CRYPTO_AMOUNT':
          return { error: CRYPTO_RULES.amount };
        default:
          return { error: planIssueMessage(result.issue, side) };
      }
  }
}

export const CHANGE_STATUS: Record<OrderChangeResult['kind'], number> = {
  done: 204,
  unknown_order: 404,
  not_owned: 403,
  off_tick: 400,
  refused: 409,
  broker_error: BEHIND_FAILED,
};

export function changeError(result: OrderChangeResult): ApiErrorBody | undefined {
  switch (result.kind) {
    case 'done':
      return undefined;
    case 'unknown_order':
      return { error: 'Order not found: it may just have filled or been cancelled.' };
    case 'not_owned':
      return { error: 'Order placed outside the desk: change it where it was placed (TWS, mobile, TradingView).' };
    case 'off_tick':
      return { error: t('This price is not on the tick size ({tick}).', { tick: String(result.tick) }) };
    case 'refused':
      return { error: result.reason };
    case 'broker_error':
      return { error: t('The broker did not confirm ({reason}). Check the order on the chart before trying again.', { reason: result.reason }) };
  }
}

type TradingRouteDeps = Pick<Desk, 'gateway' | 'store' | 'executions' | 'now' | 'observation' | 'observationState' | 'limits' | 'account' | 'dayPnl'> & {
  quotes: QuoteFeed;
  // The most one order may commit (DESK_MAX_ORDER_VALUE); null, no cap.
  maxOrderValue: number | null;
  // The pages watching the account; told by `accountChanged` of the engine's own changes (the observation), the broker
  // pushing its own.
  accountWatchers: Set<() => void>;
  accountChanged: () => void;
  liveOutage?: (() => LiveOutage) | undefined;
};

// The account and its limits, the orders sent, changed or cancelled, and the month of observation;
// returns the account's feed for the page's live stream.
export function registerTradingRoutes(app: FastifyInstance, deps: TradingRouteDeps): LiveFeed {
  const { gateway, store, executions, now, observation, observationState, limits, account, dayPnl, quotes, maxOrderValue, accountWatchers, accountChanged, liveOutage } = deps;
  const trading = { gateway, store, now, observing: observation.active, dayPnl };

  app.get(API.limits, async () => limits.current());
  app.put(API.limits, async (request, reply) => {
    const body = parsed(LimitChange, request.body, reply);
    if (!body) return reply;
    limits.change(body, now());
    return limits.current();
  });
  app.get(API.limitChanges, async () => limits.history());

  // A bracket from a plan, or an order alone (`kind: 'simple'`).
  app.post(API.orders, async (request, reply) => {
    const body = parsed(AnyOrderRequest, request.body, reply);
    if (!body) return reply;
    const placing = { ...trading, limitConfig: limits.current(), maxOrderValue, lastPrice: quotes.last, filledBy: executions.filledBy };
    const result = body.kind === 'simple' ? await placeSimpleOrder(placing, body) : await placeOrder(placing, body);
    // The broker's own emit tells the page of the change; a refused order changes nothing.
    const answer = orderResponse(result, body.kind === 'simple' ? sideOf(body.action) : body.side, gateway.account().simulated);
    // Why an order did not go, in the journal: the trader's page may have missed it.
    if (result.kind !== 'placed') request.log.warn({ order: body.symbol, refused: result.kind, reason: 'error' in answer ? answer.error : null }, 'Order not placed');
    return reply.code(STATUS[result.kind]).send(answer);
  });

  // A gesture on an order or a position names no account (an order sent does, `mode`): the page tells the one it shows, for
  // a click made on the demo account never to reach the live one, picked meanwhile on another device.
  const fromItsPage = {
    preHandler: async (request: FastifyRequest, reply: FastifyReply) => {
      const shown = ACCOUNT_CHOICES.find((each) => each === request.headers[ACCOUNT_HEADER]);
      const current = accountChoice(gateway.account());
      if (shown === current) return;
      // None: a page opened before the engine was updated.
      const refusal: ApiErrorBody = shown ? { error: accountMovedRefusal(shown, current), accountMoved: true } : { error: 'Reload this page first.' };
      return reply.code(409).send(refusal);
    },
  };

  app.delete<{ Params: { id: string } }>(`${API.orders}/:id`, fromItsPage, async (request, reply) => {
    const result = await cancelOrder(trading, request.params.id);
    return reply.code(CHANGE_STATUS[result.kind]).send(changeError(result));
  });

  // Two stops or two targets made one: `:id` dropped on `into`.
  app.post<{ Params: { id: string } }>(`${API.orders}/:id/merge`, fromItsPage, async (request, reply) => {
    const body = parsed(OrderMerge, request.body, reply);
    if (!body) return reply;
    const result = await mergeOrders(trading, request.params.id, body.into);
    return reply.code(CHANGE_STATUS[result.kind]).send(changeError(result));
  });

  app.patch<{ Params: { id: string } }>(`${API.orders}/:id`, fromItsPage, async (request, reply) => {
    const body = parsed(OrderChange, request.body, reply);
    if (!body) return reply;
    const result =
      'qty' in body
        ? await changeOrderQty(trading, request.params.id, body.qty)
        : await changeOrderPrice({ ...trading, lastPrice: quotes.last }, request.params.id, body.price);
    return reply.code(CHANGE_STATUS[result.kind]).send(changeError(result));
  });

  app.post<{ Params: { symbol: string } }>(`${API.positions}/:symbol/close`, fromItsPage, async (request, reply) => {
    const result = await closePosition({ ...trading, lastPrice: quotes.last }, request.params.symbol);
    accountChanged();
    return reply.code(CHANGE_STATUS[result.kind]).send(changeError(result));
  });


  // The month of observation: started and stopped by the trader only, its report from what the desk keeps.
  app.get(API.observation, async () => observationState());
  app.post(API.observation, async (request, reply) => {
    const body = parsed(ObservationStart, request.body, reply);
    if (!body) return reply;
    observation.start(body.days);
    accountChanged();
    return observationState();
  });
  app.delete(API.observation, async () => {
    observation.stop();
    accountChanged();
    return observationState();
  });

  return (send) => {
    const push = () => send(STREAM_EVENT.account, { ...account(), ...liveOutage?.() });
    push();
    accountWatchers.add(push);
    const stopBroker = gateway.onAccount(push);
    return () => {
      stopBroker();
      accountWatchers.delete(push);
    };
  };
}
