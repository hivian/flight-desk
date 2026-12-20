import { positionPnl, type TickRule } from '../../../shared/risk.ts';
import { CLOSE_UNIT_COPY, LEVEL_COPY, ORDER_TYPE_COPY, SIDE_COPY, TRAILING_STOP } from '../../../shared/copy.ts';
import { actionOf, roleOf } from '../../../shared/orders.ts';
import type { Account, OpenPosition, OrderType, PlanLevel, PriceAlert, Side, WorkingOrder } from '../../../shared/schemas.ts';
import { formatCount, formatMoney, formatPct, formatPrice } from '../format.ts';
import type { Tokens } from '../tokens.ts';
import { t } from '../../../shared/i18n.ts';
// Between the figures of one label.
export const FIGURE_SEPARATOR = '   ';

export const ACCOUNT_LINE_OVERLAY = 'accountLine';

export type Pnl = { text: string; gain: boolean };

export type AccountLine = {
  id: string;
  kind: 'position' | 'alert' | PlanLevel;
  price: number;
  priceText: string;
  label: string;
  pnl: Pnl | null;
  // An order of this desk: its line can be dragged to a new price.
  orderId: string | null;
  editable: boolean;
  // Dragged to a price not sent yet: its line asks to confirm it, or to put the order's back.
  drafted: boolean;
  // The position's line: a cross on it closes the trade.
  closable: boolean;
  // The order being written, not sent, or a stop or target ticked with it: its line is dragged to set its price.
  preview: PreviewLeg | null;
  // A price alert waiting: its line is dragged to move it, its cross removes it.
  alertId: string | null;
};

// The order alone being written in its window: drawn as the line it will become, dashed.
export type PreviewLeg = 'order' | 'stop' | 'target';
export type OrderPreview = { leg: PreviewLeg; kind: PlanLevel; price: number; label: string };
const PREVIEW_ID = 'preview';

// A stop or a target ticked with the order alone, before it leaves.
export const legPreview = (leg: 'stop' | 'target', price: number): OrderPreview => ({ leg, kind: leg, price, label: LEVEL_COPY[leg].label });

// Against a position held, the order closes it: a stop or a target; else it opens one.
export function orderPreview({ side, orderType, price, held }: { side: Side; orderType: OrderType; price: number; held: number }): OrderPreview {
  return { leg: 'order', kind: roleOf(held, actionOf(side), orderType), price, label: `${SIDE_COPY[side].short} ${ORDER_TYPE_COPY[orderType].word}` };
}

// A line with the fields every one shares defaulted: a plain line, not an order of the desk, not a preview.
type LineSpec = Pick<AccountLine, 'id' | 'kind' | 'price' | 'label'> & Partial<Omit<AccountLine, 'id' | 'kind' | 'price' | 'label' | 'priceText'>>;
const line = (tickOf: TickRule, spec: LineSpec): AccountLine => ({
  pnl: null,
  orderId: null,
  editable: false,
  drafted: false,
  closable: false,
  preview: null,
  alertId: null,
  ...spec,
  priceText: formatPrice(spec.price, tickOf),
});

export type AccountLineData = AccountLine & { tokens: Tokens };

type Money = Pick<Account, 'fxToBase' | 'baseCurrency'>;

// The side reads at a glance: a short position must never pass for a long one.
const positionTag = (qty: number) => `${qty > 0 ? t('▲ Long') : t('▼ Short')} ${formatCount(Math.abs(qty))}`;
const ORDER_TAG: Record<PlanLevel, (order: WorkingOrder) => string> = {
  // A trailing stop at the level IBKR has moved it to, said as such.
  stop: (order) => (order.trail ? t(TRAILING_STOP) : LEVEL_COPY.stop.label),
  target: () => LEVEL_COPY.target.label,
  entry: (order) => (order.action === 'BUY' ? t('Achat') : t('Vente')),
};

function pnlAt(position: OpenPosition, mark: number, account: Money) {
  const { amount, pct } = positionPnl(position, mark, account.fxToBase);
  if (!Number.isFinite(amount)) return null;
  return { amount: formatMoney(amount, account.baseCurrency, true), pct: formatPct(pct, 1, true), gain: amount >= 0 };
}

export function positionPnlLabel(position: OpenPosition, mark: number, account: Money): Pnl | null {
  const pnl = pnlAt(position, mark, account);
  return pnl && { text: [pnl.amount, pnl.pct].join(FIGURE_SEPARATOR), gain: pnl.gain };
}

type Input = {
  symbol: string;
  account: Pick<Account, 'positions' | 'orders'> & Money;
  lastPrice: number | null;
  tickOf: TickRule;
  // Prices dragged to but not sent yet, by order id.
  drafts?: Readonly<Record<string, number>>;
  previews?: readonly OrderPreview[];
  // The price alerts waiting, every stock's: the chart's own are drawn.
  alerts?: readonly PriceAlert[];
};

// An alert that triggers at each crossing reads so on its line, one on a bar's close its unit.
function alertLabel({ repeat, closeUnit }: PriceAlert): string {
  if (closeUnit === null) return repeat ? t('Alerte récurrente') : t('Alerte');
  const unit = CLOSE_UNIT_COPY[closeUnit];
  return repeat ? t('Alerte récurrente, clôture {unit}', { unit }) : t('Alerte, clôture {unit}', { unit });
}

export function accountLines({ symbol, account, lastPrice, tickOf, drafts = {}, previews = [], alerts = [] }: Input): AccountLine[] {
  const position = account.positions.find((p) => p.symbol === symbol);
  // An order at the market waiting for the open has no price to draw: the ticket lists it.
  const orders = account.orders
    .filter((order): order is typeof order & { price: number } => order.symbol === symbol && order.price !== null)
    .map((order): AccountLine => {
      const price = drafts[order.id] ?? order.price;
      return line(tickOf, {
        id: `order-${order.id}`,
        kind: order.role,
        price,
        label: `${ORDER_TAG[order.role](order)} ${formatCount(order.qty)}`,
        orderId: order.id,
        editable: order.ownedByDesk,
        drafted: price !== order.price,
      });
    });
  for (const alert of alerts) {
    if (alert.symbol === symbol) orders.push(line(tickOf, { id: `alert-${alert.id}`, kind: 'alert', price: alert.price, label: alertLabel(alert), editable: true, alertId: alert.id }));
  }
  for (const preview of previews) {
    orders.push(line(tickOf, { id: `${PREVIEW_ID}-${preview.leg}`, kind: preview.kind, price: preview.price, label: preview.label, editable: true, preview: preview.leg }));
  }
  if (!position || !Number.isFinite(position.avgCost)) return orders;
  const pnl = pnlAt(position, lastPrice ?? position.marketPrice, account);
  const held = line(tickOf, {
    id: 'position',
    kind: 'position',
    price: position.avgCost,
    label: positionTag(position.qty),
    pnl: pnl && { text: pnl.amount, gain: pnl.gain },
    closable: true,
  });
  return [held, ...orders];
}
