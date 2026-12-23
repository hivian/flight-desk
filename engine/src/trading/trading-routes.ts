import type { FastifyInstance } from 'fastify';
import { againstPositionMessage, chartOnlyMessage, CRYPTO_RULES, dayLockMessage, LEVEL_COPY, marketRefusalMessage, MODE_COPY, offTickMessage, planIssueMessage } from '../../../shared/copy.ts';
import { formatMoney, formatQuote } from '../../../shared/format.ts';
import { sideOf } from '../../../shared/orders.ts';
import { AnyOrderRequest, LimitChange, lotMessage, ObservationStart, OrderChange, OrderMerge, type ApiErrorBody, type OrderPlaced, type Side, type PlanLevel } from '../../../shared/schemas.ts';
import { API, STREAM_EVENT } from '../../../shared/api.ts';
import type { QuoteFeed } from '../broker/quote-feed.ts';
import type { Desk } from '../desk.ts';
import { BEHIND_FAILED, parsed, type LiveFeed } from '../http.ts';
import { cancelOrder, changeOrderPrice, changeOrderQty, closePosition, mergeOrders, type OrderChangeResult } from './order-changes.ts';
import { placeOrder, type PlaceOrderResult } from './place-order.ts';
import { placeSimpleOrder } from './place-simple.ts';
import { POSITIONS_UNKNOWN } from './order-guard.ts';
import { t } from '../../../shared/i18n.ts';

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
      return { error: t("Cette clé d'envoi a déjà servi pour un autre ordre.") };
    case 'wrong_account':
      return {
        error: t('Ordre non envoyé : il a été préparé sur un autre compte ({account}). Repasse dessus pour le renvoyer, ou abandonne-le.', { account: MODE_COPY[result.ordered].account.toLowerCase() }),
      };
    case 'stale':
      return {
        error: t('Ordre d’un autre jour, non renvoyé : IBKR ne peut plus dire s’il était déjà parti. Vérifie dans IBKR (TWS, mobile) s’il a été exécuté, puis abandonne-le.'),
      };
    case 'offline':
      return { error: t("IBKR est déconnecté : l'ordre n'est pas parti.") };
    case 'positions_unknown':
      return { error: t(POSITIONS_UNKNOWN) };
    case 'market':
      return { error: `${marketRefusalMessage(result.refusal)} ${t("L'ordre n'est pas parti.")}` };
    case 'no_price':
      return {
        error: simulated
          ? t("{what} demande un cours, et la Simulation n'en a pas pour ce titre (Alpaca ne cote que les actions américaines) : l'ordre n'est pas parti.", { what: result.orderType === 'MKT' ? t('Un ordre au marché') : t('Une entrée stop') })
          : t('{what} demande un cours en temps réel de moins d’une minute, et IBKR n’en donne pas (marché fermé, cotations différées ou titre sans échange). L’ordre n’est pas parti : prends un ordre limite.', { what: result.orderType === 'MKT' ? t('Un ordre au marché') : t('Une entrée stop') }),
      };
    case 'cap':
      return {
        error: t('Cet ordre engagerait {notional}, au-delà du plafond de {cap} par ordre. Éloigne le stop ou baisse le risque.', { notional: formatMoney(result.notional, result.currency), cap: formatMoney(result.cap, result.currency) }),
      };
    case 'locked':
      return { error: dayLockMessage(result.reached)! };
    case 'refused':
      return {
        error: `${simulated ? t("La Simulation a refusé l'ordre ({reason}) : il n'est pas parti.", { reason: result.reason }) : t("IBKR a refusé l'ordre ({reason}) : il n'est pas parti.", { reason: result.reason })}${result.journalError ? ` ${t("Échec d'écriture au journal : {error}", { error: result.journalError })}` : ''}`,
        notPlaced: true,
      };
    case 'exit_refused':
      return { error: result.reason, notPlaced: true };
    case 'exit_unconfirmed':
      return { error: t('Clôture non confirmée ({reason}) : vérifie la position et ses ordres avant tout nouvel ordre.', { reason: result.reason }) };
    case 'pair_failed':
      return {
        error: result.restored
          ? t('Le stop et l’objectif n’ont pas pu être posés ensemble ({reason}). {what} seul est remis en place, à {price} ; rien d’autre n’est parti.', { reason: result.reason, what: LEVEL_COPY[result.what as PlanLevel].subject, price: formatQuote(result.price) })
          : t('Le stop et l’objectif n’ont pas pu être posés ensemble ({reason}). {what} n’a pas pu être remis en place : la position est sans protection, repose un stop.', { reason: result.reason, what: LEVEL_COPY[result.what as PlanLevel].subject }),
        notPlaced: true,
      };
    case 'rest_failed':
      return {
        error: t('Le stop et l’objectif sont posés ensemble. {what} manque sur les {qty} actions restantes ({reason}) : repose-le à {price}.', { what: LEVEL_COPY[result.what as PlanLevel].subject, qty: result.qty, reason: result.reason, price: formatQuote(result.price) }),
        notPlaced: false,
      };
    case 'broker_error':
      return {
        error: `${t("Le courtier n'a pas confirmé l'ordre ({reason}). Il est peut-être parti : renvoie le même ordre, il ne sera pas doublé.", { reason: result.reason })}${
          result.journalError ? ` ${t("Échec d'écriture au journal : {error}", { error: result.journalError })}` : ''
        }`,
      };
    case 'invalid':
      switch (result.issue) {
        case 'UNKNOWN_SYMBOL':
          return { error: t('Symbole inconnu : {symbol}.', { symbol: result.symbol }) };
        case 'CHART_ONLY':
          return { error: chartOnlyMessage(result.symbol) };
        case 'OFF_TICK':
          return { error: offTickMessage(result.level, result.tick) };
        case 'ODD_LOT':
          return { error: lotMessage(result.symbol, result.lot) };
        case 'AGAINST_POSITION':
          return { error: againstPositionMessage(result.symbol, result.held) };
        case 'LEGS_ON_EXIT':
          return { error: t("Un ordre qui ferme la position ne prend ni stop ni objectif : ils en ouvriraient une à l'envers.") };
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
      return { error: t("Ordre introuvable : il vient peut-être d'être exécuté ou annulé.") };
    case 'not_owned':
      return { error: t('Ordre passé hors du poste : change-le là où il a été passé (TWS, mobile, TradingView).') };
    case 'off_tick':
      return { error: t("Ce prix n'est pas sur le pas de cotation ({tick}).", { tick: String(result.tick) }) };
    case 'refused':
      return { error: result.reason };
    case 'broker_error':
      return { error: t("Le courtier n'a pas confirmé ({reason}). Vérifie l'ordre sur le graphique avant de réessayer.", { reason: result.reason }) };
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
};

// The account and its limits, the orders sent, changed or cancelled, and the month of observation;
// returns the account's feed for the page's live stream.
export function registerTradingRoutes(app: FastifyInstance, deps: TradingRouteDeps): LiveFeed {
  const { gateway, store, executions, now, observation, observationState, limits, account, dayPnl, quotes, maxOrderValue, accountWatchers, accountChanged } = deps;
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
    if (result.kind !== 'placed') request.log.warn({ order: body.symbol, refused: result.kind, reason: 'error' in answer ? answer.error : null }, 'Ordre non passé');
    return reply.code(STATUS[result.kind]).send(answer);
  });

  app.delete<{ Params: { id: string } }>(`${API.orders}/:id`, async (request, reply) => {
    const result = await cancelOrder(trading, request.params.id);
    return reply.code(CHANGE_STATUS[result.kind]).send(changeError(result));
  });

  // Two stops or two targets made one: `:id` dropped on `into`.
  app.post<{ Params: { id: string } }>(`${API.orders}/:id/merge`, async (request, reply) => {
    const body = parsed(OrderMerge, request.body, reply);
    if (!body) return reply;
    const result = await mergeOrders(trading, request.params.id, body.into);
    return reply.code(CHANGE_STATUS[result.kind]).send(changeError(result));
  });

  app.patch<{ Params: { id: string } }>(`${API.orders}/:id`, async (request, reply) => {
    const body = parsed(OrderChange, request.body, reply);
    if (!body) return reply;
    const result =
      'qty' in body
        ? await changeOrderQty(trading, request.params.id, body.qty)
        : await changeOrderPrice({ ...trading, lastPrice: quotes.last }, request.params.id, body.price);
    return reply.code(CHANGE_STATUS[result.kind]).send(changeError(result));
  });

  app.post<{ Params: { symbol: string } }>(`${API.positions}/:symbol/close`, async (request, reply) => {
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
    const push = () => send(STREAM_EVENT.account, account());
    push();
    accountWatchers.add(push);
    const stopBroker = gateway.onAccount(push);
    return () => {
      stopBroker();
      accountWatchers.delete(push);
    };
  };
}
