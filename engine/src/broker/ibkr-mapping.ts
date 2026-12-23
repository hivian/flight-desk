import { closesPosition } from '../../../shared/orders.ts';
import { fxRate } from '../../../shared/risk.ts';
import { isCurrency, listingSymbol, type Bar, type FxRates, type Period, type PlanLevel, type Preset, type WorkingOrder, Tif } from '../../../shared/schemas.ts';
import type { AccountPositionsUpdate, OpenOrder, Position } from '@stoqey/ib';
import { pad, DAY_MS, deskDay, deskMonday, WEEK_DAYS, zonedTime } from '../../../shared/time.ts';
import { brokerExecution, type BrokerExecution } from './gateway.ts';
import { msg, t, translated } from '../../../shared/i18n.ts';

export const PAGE_DURATION: Record<Preset, string> = {
  '1m': '2 D',
  '2m': '4 D',
  '3m': '6 D',
  '5m': '10 D',
  '10m': '15 D',
  '15m': '20 D',
  '30m': '1 M',
  '1h': '2 M',
  '2h': '3 M',
  '3h': '4 M',
  '4h': '6 M',
  '1D': '2 Y',
  '1W': '10 Y',
  '2W': '10 Y',
  '1M': '20 Y',
  '3M': '20 Y',
  '6M': '20 Y',
  '1Y': '20 Y',
};

// What a page of each period covers at least: a month counted as 28 days.
const SPAN_UNIT_MS: Record<string, number> = { S: 1000, D: DAY_MS, W: WEEK_DAYS * DAY_MS, M: 28 * DAY_MS, Y: 365 * DAY_MS };
export const PAGE_SPAN_MS = Object.fromEntries(
  Object.entries(PAGE_DURATION).map(([period, duration]) => {
    const [count, unit] = duration.split(' ');
    return [period, Number(count) * SPAN_UNIT_MS[unit!]!];
  }),
) as Record<Preset, number>;

export const LATEST_DURATION: Record<Preset, string> = {
  '1m': '600 S',
  '2m': '1200 S',
  '3m': '1800 S',
  '5m': '3600 S',
  '10m': '7200 S',
  '15m': '7200 S',
  '30m': '1 D',
  '1h': '1 D',
  '2h': '2 D',
  '3h': '2 D',
  '4h': '2 D',
  '1D': '5 D',
  '1W': '1 M',
  '2W': '1 M',
  '1M': '1 Y',
  '3M': '1 Y',
  '6M': '1 Y',
  '1Y': '1 Y',
};

const SECONDS_MS = 1000;
const DATE_ONLY = /^(\d{4})(\d{2})(\d{2})$/;
const UTC_DATE_TIME = /^(\d{4})(\d{2})(\d{2})-(\d{2}):(\d{2}):(\d{2})$/;
const ZONED_DATE_TIME = /^(\d{4})(\d{2})(\d{2}) (\d{2}):(\d{2}):(\d{2}) (\S+)$/;

export function ibkrDateTime(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}-${pad(d.getUTCHours())}:${pad(
    d.getUTCMinutes(),
  )}:${pad(d.getUTCSeconds())}`;
}

export function barTime(raw: string): number | null {
  const date = DATE_ONLY.exec(raw);
  if (date) return Date.UTC(Number(date[1]), Number(date[2]) - 1, Number(date[3]));
  const seconds = Number(raw);
  return Number.isFinite(seconds) && seconds > 0 ? seconds * SECONDS_MS : null;
}

// The same gateway answers in UTC (20261103-09:54:31) or in local time with its zone (20261103 10:54:31 MET),
// depending on the session.
export function executionTime(raw: string): number | null {
  const utc = UTC_DATE_TIME.exec(raw);
  const zoned = utc ? null : ZONED_DATE_TIME.exec(raw);
  const match = utc ?? zoned;
  if (!match) return null;
  const [year, month, day, hours, minutes, seconds] = match.slice(1, 7).map(Number) as [number, number, number, number, number, number];
  if (!zoned) return Date.UTC(year, month - 1, day, hours, minutes, seconds);
  try {
    return zonedTime(zoned[7]!, year, month, day, hours, minutes, seconds);
  } catch {
    return null;
  }
}

type RawBar = { time?: string; open?: number; high?: number; low?: number; close?: number; volume?: number };

export function toBar(raw: RawBar): Bar | null {
  const time = raw.time === undefined ? null : barTime(raw.time);
  const { open, high, low, close } = raw;
  if (time === null || open === undefined || high === undefined || low === undefined || close === undefined) return null;
  return { time, open, high, low, close, volume: Math.max(0, raw.volume ?? 0) };
}

// IBKR stamps a weekly or monthly bar with its last day, and a page ending inside a week or a month comes back as that
// week or month cut short: a page older than `to` keeps only the weeks or months before the one `to` falls in.
const monthOf = (time: number) => deskDay(time).slice(0, 7);
export function isBefore(bar: Bar, to: number, period: Period): boolean {
  if (period === '1M') return monthOf(bar.time) < monthOf(to);
  if (period === '1W') return deskMonday(bar.time) < deskMonday(to);
  return bar.time < to;
}

// currency: the desk's price unit (GBX for a London stock in pence), empty while unknown.
export type HeldPosition = { conId: number; symbol: string; qty: number; avgCost: number; currency: string };

// What the positions stand to lose down to their stops, in % of the account. `stops` are the live ones (activeStops).
export function openRiskPct(
  positions: readonly Pick<HeldPosition, 'symbol' | 'qty' | 'avgCost' | 'currency'>[],
  stops: readonly Pick<WorkingOrder, 'symbol' | 'action' | 'price' | 'qty'>[],
  fxToBase: FxRates,
  nav: number,
): number {
  let risk = 0;
  for (const position of positions) {
    if (position.qty === 0) continue;
    const long = position.qty > 0;
    const covering = stops.filter((s) => s.symbol === position.symbol && s.action === (long ? 'SELL' : 'BUY'));
    const coveredQty = covering.reduce((sum, s) => sum + s.qty, 0);
    if (coveredQty < Math.abs(position.qty)) return Number.NaN;
    // A stop always has its trigger price; one without could not be measured, and measures nothing.
    const prices = covering.map((s) => s.price ?? Number.NaN);
    const worstStop = long ? Math.min(...prices) : Math.max(...prices);
    const lossPerShare = long ? position.avgCost - worstStop : worstStop - position.avgCost;
    risk += Math.abs(position.qty) * Math.max(0, lossPerShare) * fxRate(fxToBase, position.currency);
  }
  return (risk / nav) * 100;
}

export type RawOrder = {
  orderId: number;
  clientId: number;
  permId: number;
  parentId: number;
  ocaGroup?: string;
  symbol: string;
  conId: number;
  currency?: string;
  action: 'BUY' | 'SELL';
  orderType: string;
  lmtPrice?: number;
  auxPrice?: number;
  trailStopPrice?: number;
  trailingPercent?: number;
  outsideRth?: boolean;
  tif?: string;
  remaining: number;
};

const TRAILING_TYPES = new Set(['TRAIL', 'TRAIL LIMIT']);
const STOP_TYPES = new Set(['STP', 'STP LMT', ...TRAILING_TYPES]);
export const isStopType = (orderType: string) => STOP_TYPES.has(orderType);
const isStop = (order: RawOrder) => isStopType(order.orderType);

// A trailing order keeps its trailing amount in auxPrice (or its percent in trailingPercent); the price it would trigger
// at is trailStopPrice.
const triggerPrice = (order: RawOrder) =>
  !isStop(order) ? order.lmtPrice : TRAILING_TYPES.has(order.orderType) ? order.trailStopPrice : order.auxPrice;
const trailOf = ({ orderType, trailingPercent, auxPrice }: RawOrder): WorkingOrder['trail'] =>
  !TRAILING_TYPES.has(orderType) ? undefined : trailingPercent !== undefined && trailingPercent > 0 ? { unit: 'percent', value: trailingPercent } : auxPrice !== undefined && auxPrice > 0 ? { unit: 'amount', value: auxPrice } : undefined;

// A child names its bracket by its parent's order id. Placed from another client (TWS, mobile, an earlier session), it
// comes back with parentId 0, and the children of its bracket share an OCA group named after the parent's permId.
const childKey = (order: RawOrder) => (order.parentId > 0 ? `order-${order.parentId}` : order.ocaGroup ? `oca-${order.ocaGroup}` : null);
// The keys an entry's children would name it by.
const parentKeys = (order: RawOrder) => [order.orderId > 0 ? `order-${order.orderId}` : null, order.permId > 0 ? `oca-${order.permId}` : null];
const isBracketChild = (order: RawOrder, orders: readonly RawOrder[]) => {
  const key = childKey(order);
  return order.parentId > 0 || (key !== null && orders.some((o) => parentKeys(o).includes(key)));
};

// The desk's exit pairs name their OCA group `oca-<ref>`: exits, whatever the position.
const EXIT_PAIR_GROUP = /^oca-/;
function orderRole(order: RawOrder, orders: readonly RawOrder[], positions: readonly HeldPosition[]): PlanLevel {
  if (isBracketChild(order, orders) || EXIT_PAIR_GROUP.test(order.ocaGroup ?? '')) return isStop(order) ? 'stop' : 'target';
  const held = positions.find((p) => p.conId === order.conId)?.qty ?? 0;
  return closesPosition(held, order.action) ? (isStop(order) ? 'stop' : 'target') : 'entry';
}

// A child's bracket, or the one an entry heads when its children are listed.
const bracketOf = (order: RawOrder, orders: readonly RawOrder[]): string | null =>
  childKey(order) ?? parentKeys(order).find((key) => key !== null && orders.some((o) => childKey(o) === key)) ?? null;

// An order IBKR will not work any more: cancelled, by the desk or by IBKR, or refused (inactive).
export const CANCELLED_STATUSES: ReadonlySet<string> = new Set(['Cancelled', 'ApiCancelled']);
export const INACTIVE_STATUS = 'Inactive';
const DEAD_STATUSES: ReadonlySet<string> = new Set([...CANCELLED_STATUSES, INACTIVE_STATUS]);
// Cancelled, refused or never activated: IBKR keeps listing such an order among the open ones for a while.
export const isDead = (open: Pick<OpenOrder, 'orderState'>) => DEAD_STATUSES.has(String(open.orderState.status));

// The orders still working at IBKR, in the desk's terms. A dead order is left out: a refused stop must not count as
// protection, nor silence the alert for a position without one.
export function rawOrdersOf(open: readonly OpenOrder[], symbolOf: (conId: number) => string | undefined): RawOrder[] {
  return open.flatMap((o) => {
    const symbol = (o.contract.conId && symbolOf(o.contract.conId)) || (o.contract.symbol && o.contract.currency ? listingSymbol(o.contract.symbol, o.contract.currency) : o.contract.symbol);
    const action = String(o.order.action);
    if (isDead(o) || !o.contract.conId || !symbol || (action !== 'BUY' && action !== 'SELL')) return [];
    return [
      {
        orderId: o.orderId,
        clientId: o.order.clientId ?? 0,
        permId: o.order.permId ?? 0,
        parentId: o.order.parentId ?? 0,
        ocaGroup: o.order.ocaGroup,
        symbol,
        conId: o.contract.conId,
        currency: o.contract.currency,
        action,
        orderType: String(o.order.orderType),
        lmtPrice: o.order.lmtPrice,
        auxPrice: o.order.auxPrice,
        trailStopPrice: o.order.trailStopPrice,
        trailingPercent: o.order.trailingPercent,
        outsideRth: o.order.outsideRth,
        tif: o.order.tif,
        remaining: o.orderStatus?.remaining ?? o.order.totalQuantity ?? 0,
      },
    ];
  });
}

export function workingOrders(orders: readonly RawOrder[], positions: readonly HeldPosition[], deskClientId: number): WorkingOrder[] {
  return orders.flatMap((order) => {
    if (order.remaining <= 0) return [];
    const trigger = triggerPrice(order);
    const price = trigger !== undefined && trigger > 0 ? trigger : null;
    const trail = trailOf(order);
    const tif = Tif.safeParse(order.tif);
    return [
      {
        id: String(order.permId || order.orderId),
        symbol: order.symbol,
        action: order.action,
        role: orderRole(order, orders, positions),
        price,
        // A trailing stop is a stop in the desk's terms, its distance beside.
        ...(order.orderType === 'LMT' || order.orderType === 'STP' || order.orderType === 'MKT' ? { orderType: order.orderType } : order.orderType === 'STP LMT' ? { orderType: 'STPLMT' as const } : order.orderType === 'TRAIL' ? { orderType: 'STP' as const } : {}),
        ...(trail ? { trail } : {}),
        ...(tif.success ? { tif: tif.data } : {}),
        ...(isCurrency(order.currency) ? { currency: order.currency } : {}),
        ...(order.outsideRth ? { outsideRth: true } : {}),
        ...(order.orderType === 'STP LMT' && order.lmtPrice !== undefined ? { limitPrice: order.lmtPrice } : {}),
        qty: order.remaining,
        ownedByDesk: order.clientId === deskClientId,
        bracket: bracketOf(order, orders),
      },
    ];
  });
}

type RawExecution = {
  secType?: string;
  symbol?: string;
  currency?: string;
  execId?: string;
  permId?: number;
  orderRef?: string;
  side?: string;
  shares?: number;
  price?: number;
  time?: string;
};
type RawCommission = { execId?: string; commission?: number; currency?: string };

const EXECUTION_SIDE: Record<string, BrokerExecution['side']> = { BOT: 'BUY', SLD: 'SELL' };

// Fills of stocks in the currencies the desk trades only. A fill whose exchange rate is not known yet waits for the next
// reading: executions are written once and never corrected.
export function toExecutions(
  raw: readonly RawExecution[],
  commissions: readonly RawCommission[],
  fxToBase: FxRates,
): BrokerExecution[] {
  return raw.flatMap((e) => {
    const report = commissions.find((c) => c.execId === e.execId);
    return brokerExecution({
      execId: e.execId,
      permId: e.permId,
      orderRef: e.orderRef,
      symbol: e.symbol,
      currency: e.currency,
      side: EXECUTION_SIDE[e.side ?? ''] ?? null,
      qty: e.shares ?? 0,
      price: e.price ?? 0,
      executedAt: e.time === undefined ? null : executionTime(e.time),
      fxToBase: fxRate(fxToBase, e.currency ?? ''),
      commission: report ? (report.commission ?? Number.NaN) * fxRate(fxToBase, report.currency ?? '') : null,
      stock: e.secType === 'STK',
    });
  });
}

// IBKR's code 162 covers every historical data error, the end of a stock's history as well as a login in use elsewhere:
// the text tells them apart.
const DATA_REFUSALS: Record<number, string> = translated({
  354: msg("IBKR refuse les données : pas d'abonnement aux cotations pour cette valeur."),
  10197: msg('IBKR refuse les données : une autre session utilise les mêmes cotations.'),
});
const ELSEWHERE = msg('IBKR refuse les données : ton identifiant a une autre session ouverte. Souvent la passerelle du compte réel, restée connectée après le passage en démo (Se déconnecter, dans le menu des comptes, sur le réel) ; sinon le portail, le mobile ou TradingView.');
const ELSEWHERE_TEXT = /different IP|competing live session/i;
const NO_DATA_TEXT = /HMDS query returned no data/i;

export const textOf = (failure: unknown) => {
  const { error, message } = (failure ?? {}) as { error?: { message?: string }; message?: string };
  return error?.message ?? message ?? String(failure);
};

export const isEndOfHistory = (failure: unknown) => NO_DATA_TEXT.test(textOf(failure));

export function describeIbkrFailure(failure: unknown): Error {
  const code = (failure as { code?: unknown } | null)?.code;
  const known = typeof code === 'number' ? DATA_REFUSALS[code] : undefined;
  if (known) return new Error(known);
  const text = textOf(failure);
  if (ELSEWHERE_TEXT.test(text)) return new Error(t(ELSEWHERE));
  // The desk's own words already name IBKR.
  if (text.startsWith('IBKR')) return new Error(text);
  return new Error(`IBKR : ${text.replace(/^Historical Market Data Service error message:\s*/, '')}`);
}

// The account's positions after an update of IBKR's stream. The library's own list (`all`) cannot be trusted once a
// position goes to zero: it splices from that position to the end of its list (`splice(index)`), dropping every one held
// after it. Its first full list, at the end of IBKR's enumeration, is whole; after it, only the change it reports is
// applied, by contract.
export function positionsAfter(current: readonly Position[], update: AccountPositionsUpdate, accountId: string): Position[] {
  const of = (positions: AccountPositionsUpdate['all'] | undefined) => positions?.get(accountId) ?? [];
  if (!update.added && !update.changed && !update.removed) return [...of(update.all)];
  const byContract = new Map(current.map((p) => [p.contract.conId, p]));
  for (const p of [...of(update.added), ...of(update.changed)]) byContract.set(p.contract.conId, p);
  for (const p of of(update.removed)) byContract.delete(p.contract.conId);
  return [...byContract.values()];
}
