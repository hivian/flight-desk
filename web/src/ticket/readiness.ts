import { againstPositionMessage, chartOnlyMessage, CRYPTO_RULES, dayLockMessage, marketRefusalMessage, planIssueMessage } from '../../../shared/copy.ts';
import { againstPosition, closesPosition, exitRole, exitThroughMarket, exposureWithPair, legIssue, loneExits, sideOf, stopPastPrice, workingExits, type OrderAction } from '../../../shared/orders.ts';
import { breachedKinds, checks, dayLock, marketRefusal, measuredPlan, planIssue, sizePlan, unsized, type Exposure, type Plan, type Sizing } from '../../../shared/risk.ts';
import { chartOnly, isCryptoSymbol, lotMessage, type Account, type OrderType, type Check, type LimitConfig, type LimitKind } from '../../../shared/schemas.ts';
import type { AttachedLegs } from './SimpleOrder.tsx';
import { msg, t } from '../../../shared/i18n.ts';

const marketText = (refusal: ReturnType<typeof marketRefusal>) => (refusal ? marketRefusalMessage(refusal) : null);

const NO_PLAN = msg('Pose ton plan sur le graphique.');
const OFFLINE = msg('IBKR est déconnecté : envoi impossible tant que la connexion ne revient pas.');
const NO_SHARE = msg('Ce risque ne couvre pas une seule action : augmente-le ou rapproche le stop.');
const NO_SIZE = msg('Choisis un risque ou un nombre d’actions.');
const NO_PRICE = msg("Pas encore de cours : entre le prix de l'ordre.");
const NO_QTY = msg("Entre le nombre d'actions.");
// A stop or a market order places itself against the price: none yet, no order.
const NO_LAST: Record<OrderType, string | null> = {
  STP: msg('Pas encore de cours : un stop se place par rapport à lui.'),
  STPLMT: msg('Pas encore de cours : un stop limite se place par rapport à lui.'),
  MKT: msg('Pas encore de cours : un ordre au marché partirait à l’aveugle.'),
  LMT: null,
};

type ReadinessInput = {
  symbol: string;
  plan: Plan | null;
  sizing: Sizing;
  account: Account;
  limitConfig: LimitConfig;
  orderType: OrderType;
  // The stock's last price, null before the first: what the market refusals measure against.
  lastPrice: number | null;
};

export type Readiness = {
  exposure: Exposure | null;
  checks: Check[];
  // The limits past: warnings, none holds the order (the day's lock is a blocker).
  breached: LimitKind[];
  blocker: string | null;
};

export function orderReadiness({ symbol, plan, sizing, account, limitConfig, orderType, lastPrice }: ReadinessInput): Readiness {
  const issue = plan ? planIssue(plan) : null;
  // An order at the market fills at the market, not at the plan's entry: measured from the last price, as the engine does.
  const measured = plan && measuredPlan(plan, orderType, lastPrice);
  const exposure = measured ? sizePlan(measured, sizing) : null;
  // No size chosen, nothing to hold against the limits: 0 % would read as kept.
  const results = exposure && plan && !unsized(sizing) ? checks(exposure, account, limitConfig, { symbol, side: plan.side, fxToBase: sizing.fxToBase }) : [];
  const held = account.positions.find((p) => p.symbol === symbol)?.qty ?? 0;
  const blocker =
    [
      chartOnly(symbol) ? chartOnlyMessage(symbol) : null,
      account.connected ? null : t(OFFLINE),
      dayLockMessage(dayLock(account, limitConfig)),
      plan ? null : t(NO_PLAN),
      plan && againstPosition(held, plan.side) ? againstPositionMessage(symbol, held) : null,
      plan && issue ? planIssueMessage(issue, plan.side) : null,
      plan && !issue ? marketText(marketRefusal({ ...plan, orderType }, lastPrice)) : null,
      exposure?.qty === 0 ? t(unsized(sizing) ? NO_SIZE : NO_SHARE) : null,
      exposure && sizing.lot && sizing.lot > 1 && exposure.qty % sizing.lot !== 0 ? lotMessage(symbol, sizing.lot) : null,
    ].find((reason) => reason !== null) ?? null;
  return { exposure, checks: results, breached: breachedKinds(results), blocker };
}

type SimpleInput = {
  symbol: string;
  account: Account;
  action: OrderAction;
  orderType: OrderType;
  // Null at the market.
  price: number | null;
  // A stop limit's limit.
  limitPrice?: number | null;
  qty: number | null;
  // Its stop and target ticked; ignored on an order that closes the position.
  legs: AttachedLegs;
  lastPrice: number | null;
  // A cryptocurrency bought at the market: the amount typed, in its currency.
  cashQty?: number | null;
  // The shares the stock trades by (a Hong Kong board lot).
  lot?: number;
  // The limits in force, for the day's lock on an order that opens a position; absent, no lock.
  limitConfig?: LimitConfig;
};

type SimpleReadiness = {
  // Against a position held, the order closes it (in part or in full).
  closes: boolean;
  stop: number | null;
  target: number | null;
  blocker: string | null;
};

// The same rules the engine applies to an order alone (place-simple.ts), read before it is sent: what blocks it, in
// the order the trader fills the ticket.
// An exit past the shares held, with the exits already working: what IBKR would do with it named on its accounts.
const OVER_HELD = {
  SELL: {
    ibkr: msg('Ton stop ou ton objectif vend déjà {working} actions : en vendre {qty} de plus dépasserait les {held} détenues, et IBKR refuserait cette vente à découvert. Solde la position, ou annule d’abord ces ordres.'),
    sim: msg('Ton stop ou ton objectif vend déjà {working} actions : en vendre {qty} de plus dépasserait les {held} détenues. Solde la position, ou annule d’abord ces ordres.'),
  },
  BUY: {
    ibkr: msg('Ton stop ou ton objectif rachète déjà {working} actions : en racheter {qty} de plus dépasserait les {held} vendues à découvert, et IBKR le refuserait. Solde la position, ou annule d’abord ces ordres.'),
    sim: msg('Ton stop ou ton objectif rachète déjà {working} actions : en racheter {qty} de plus dépasserait les {held} vendues à découvert. Solde la position, ou annule d’abord ces ordres.'),
  },
} as const;

export function simpleOrderReadiness({ symbol, account, action, orderType, price, limitPrice = null, qty, legs, lastPrice, cashQty = null, lot = 1, limitConfig }: SimpleInput): SimpleReadiness {
  const side = sideOf(action);
  const held = account.positions.find((p) => p.symbol === symbol)?.qty ?? 0;
  const closes = closesPosition(held, action, qty ?? undefined);
  const stop = closes ? null : legs.stop;
  const target = closes ? null : legs.target;
  const market = orderType === 'MKT';
  // The price it fills at: its own, or the last one at the market.
  const fillsAt = market ? lastPrice : price;
  const against = price !== null && lastPrice !== null;
  const marketIssue =
    against && !closes && (orderType === 'STP' || orderType === 'STPLMT') && stopPastPrice(side, price, lastPrice)
      ? marketRefusalMessage({ kind: 'STOP_ENTRY_PAST_PRICE', side, last: lastPrice })
      : against && closes && !market && exitThroughMarket(exitRole(orderType), action, price, lastPrice)
        ? marketRefusalMessage({ kind: 'EXIT_THROUGH_MARKET', role: exitRole(orderType), last: lastPrice })
        : null;
  const legs_ = fillsAt === null ? null : legIssue(side, fillsAt, { stop, target });
  // IBKR counts the working stop and target with this order as shares to sell (or buy back): past the position, it
  // refuses the lot as a short sale on a stock it cannot lend. A bracket's stop and target count once (OCA).
  const working = closes ? workingExits(account.orders, symbol, action) : 0;
  // The engine handles two cases itself: a market order for the whole position cancels the exits first; an exit added
  // to a position with one exit alone of the other role is paired with it, the rest of the bigger one alone, as long as
  // the exits then sell no more than the position.
  const alone = closes ? loneExits(account.orders.filter((o) => o.symbol === symbol && o.ownedByDesk && o.role !== 'entry' && o.action === action)) : [];
  const handled =
    (market && qty !== null && qty === Math.abs(held)) ||
    (!market && qty !== null && alone.length === 1 && alone[0]!.role !== exitRole(orderType) && exposureWithPair(working, alone[0]!.qty, qty) <= Math.abs(held));
  const overHeld =
    closes && !handled && qty !== null && working > 0 && qty + working > Math.abs(held)
      ? t(OVER_HELD[action][account.simulated ? 'sim' : 'ibkr'], { working, qty, held: Math.abs(held) })
      : null;
  const crypto = isCryptoSymbol(symbol);
  const blocker =
    [
      chartOnly(symbol) ? chartOnlyMessage(symbol) : null,
      account.connected ? null : t(OFFLINE),
      !closes && limitConfig ? dayLockMessage(dayLock(account, limitConfig)) : null,
      crypto && (orderType === 'STP' || orderType === 'STPLMT') ? CRYPTO_RULES.orderType : null,
      crypto && (legs.stop !== null || legs.target !== null) ? CRYPTO_RULES.legs : null,
      !market && price === null ? t(NO_PRICE) : null,
      orderType === 'STPLMT' && limitPrice === null ? t('Entre la limite du stop limite.') : null,
      orderType === 'STPLMT' && price !== null && limitPrice !== null && (action === 'SELL' ? limitPrice > price : limitPrice < price) ? t('La limite d’un stop limite va sous le stop pour une vente, au-dessus pour un achat.') : null,
      crypto && action === 'BUY' && market && cashQty === null ? CRYPTO_RULES.amount : null,
      qty === null ? t(NO_QTY) : null,
      lot > 1 && qty !== null && qty % lot !== 0 ? lotMessage(symbol, lot) : null,
      lastPrice === null && NO_LAST[orderType] !== null ? t(NO_LAST[orderType]) : null,
      marketIssue,
      overHeld,
      legs_ ? planIssueMessage(legs_, side) : null,
    ].find((reason) => reason !== null) ?? null;
  return { closes, stop, target, blocker };
}

// The shares the working exits of a stock already sell (or buy back): a bracket's stop and target once, the largest.
