import type { Currency, Side, TradeSummary } from '../../../shared/schemas.ts';
import type { BrokerExecution } from '../broker/gateway.ts';

// A trade as the fills make it: the summary's own figures (qty the largest size held, an open one's the size held now;
// the entry unknown for a position opened before the first recorded fill; the P&L once closed with its entry known),
// its largest size apart (the risk it took), and what ties it to the fills.
export type Trade = Pick<TradeSummary, 'symbol' | 'currency' | 'side' | 'openedAt' | 'closedAt' | 'qty' | 'entryPrice' | 'exitPrice' | 'pnl' | 'commissions'> & {
  maxQty: number;
  entryFxToBase: number | null;
  orderRefs: string[];
  execIds: string[];
};

const EPSILON = 1e-9;

type Leg = { qty: number; price: number; fx: number };

type Building = {
  symbol: string;
  currency: Currency;
  side: Side;
  openedAt: number;
  // Already open before the first recorded fill: its entry is unknown.
  openedEarlier: boolean;
  maxQty: number;
  entries: Leg[];
  exits: Leg[];
  commissions: number;
  orderRefs: Set<string>;
  execIds: Set<string>;
};

const start = (fill: BrokerExecution, side: Side, openedEarlier: boolean, size: number): Building => ({
  symbol: fill.symbol,
  currency: fill.currency,
  side,
  openedAt: fill.executedAt,
  openedEarlier,
  maxQty: size,
  entries: [],
  exits: [],
  commissions: 0,
  orderRefs: new Set(),
  execIds: new Set(),
});

function take(trade: Building, fill: BrokerExecution, legs: Leg[], qty: number): void {
  legs.push({ qty, price: fill.price, fx: fill.fxToBase });
  trade.commissions += ((fill.commission ?? 0) * qty) / fill.qty;
  if (fill.orderRef) trade.orderRefs.add(fill.orderRef);
  trade.execIds.add(fill.execId);
}

const averagePrice = (legs: Leg[]) => {
  const qty = legs.reduce((sum, leg) => sum + leg.qty, 0);
  return qty > 0 ? legs.reduce((sum, leg) => sum + leg.qty * leg.price, 0) / qty : null;
};
const baseValue = (legs: Leg[]) => legs.reduce((sum, leg) => sum + leg.qty * leg.price * leg.fx, 0);

function finish(trade: Building, closedAt: number | null, qty: number): Trade {
  const direction = trade.side === 'LONG' ? 1 : -1;
  const known = closedAt !== null && !trade.openedEarlier;
  return {
    symbol: trade.symbol,
    currency: trade.currency,
    side: trade.side,
    openedAt: trade.openedAt,
    closedAt,
    qty,
    maxQty: trade.maxQty,
    entryPrice: trade.openedEarlier ? null : averagePrice(trade.entries),
    exitPrice: averagePrice(trade.exits),
    pnl: known ? direction * (baseValue(trade.exits) - baseValue(trade.entries)) - trade.commissions : null,
    commissions: trade.commissions,
    entryFxToBase: trade.entries[0]?.fx ?? null,
    orderRefs: [...trade.orderRefs],
    execIds: [...trade.execIds],
  };
}

const signed = (fill: BrokerExecution) => (fill.side === 'BUY' ? fill.qty : -fill.qty);
const sideOf = (position: number): Side => (position > 0 ? 'LONG' : 'SHORT');

// A trade opens when the position leaves zero and closes when it gets back there. A fill that crosses zero closes
// one trade and opens the reverse one. `held` is the broker's current position per symbol: what the recorded fills
// do not explain was already open before them. Null when unknown: the fills start from no position.
export function matchTrades(executions: readonly BrokerExecution[], held: Readonly<Record<string, number>> | null): Trade[] {
  const sorted = executions.toSorted((a, b) => a.executedAt - b.executedAt || a.execId.localeCompare(b.execId));
  const symbols = [...new Set(sorted.map((fill) => fill.symbol))];
  const trades: Trade[] = [];
  for (const symbol of symbols) {
    const fills = sorted.filter((fill) => fill.symbol === symbol);
    let position = held === null ? 0 : (held[symbol] ?? 0) - fills.reduce((sum, fill) => sum + signed(fill), 0);
    let current: Building | null = Math.abs(position) > EPSILON ? start(fills[0]!, sideOf(position), true, Math.abs(position)) : null;
    for (const fill of fills) {
      let remaining = signed(fill);
      while (Math.abs(remaining) > EPSILON) {
        current ??= start(fill, sideOf(remaining), false, 0);
        const adding = Math.sign(remaining) === Math.sign(position) || Math.abs(position) < EPSILON;
        const qty = adding ? Math.abs(remaining) : Math.min(Math.abs(remaining), Math.abs(position));
        take(current, fill, adding ? current.entries : current.exits, qty);
        const step = Math.sign(remaining) * qty;
        position += step;
        remaining -= step;
        current.maxQty = Math.max(current.maxQty, Math.abs(position));
        if (Math.abs(position) < EPSILON) {
          position = 0;
          trades.push(finish(current, fill.executedAt, current.maxQty));
          current = null;
        }
      }
    }
    // Still open: its size is the position held now, the broker's when known, as every other view shows it.
    if (current) trades.push(finish(current, null, Math.abs(position)));
  }
  return trades;
}
