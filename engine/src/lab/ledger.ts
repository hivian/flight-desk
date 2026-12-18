import { LAB_DEFAULTS, type LabOrder, type LabPosition } from '../../../shared/lab.ts';
import { applyFill, legAction, type Held, type OrderAction } from '../../../shared/orders.ts';
import { roundToTick } from '../../../shared/risk.ts';
import type { Bar, Currency } from '../../../shared/schemas.ts';

// The lab's ledger, pure: what one daily bar does to a stock's working orders, and what a fill does to the cash and
// the shares held. Nothing here knows a broker.

type LedgerFill = { order: LabOrder; price: number; action: OrderAction };
// working: the orders still waiting after the bar, a sibling cut down to the size its pair left it; cancelled: the
// siblings a fill took out whole (a bracket's stop and target take each other out).
type BarOutcome = { fills: LedgerFill[]; working: LabOrder[]; cancelled: LabOrder[] };

// What the market takes from a fill that goes through it: a tick or so against the trader. A limit never pays it.
const slipped = (price: number, action: OrderAction, tick: number) => price + (action === 'BUY' ? 1 : -1) * LAB_DEFAULTS.slippageTicks * tick;

// Where an entry fills on the bar, by its type: at the market at the open, slipped; a limit at its price or better, the
// open when the bar gaps through it; a stop at its price slipped, or at the open past it. Null when the bar does not
// reach it.
function entryFill(order: LabOrder, bar: Bar, tick: number): number | null {
  const action = legAction(order.side, order.role);
  if (order.orderType === 'MKT') return slipped(bar.open, action, tick);
  const buying = action === 'BUY';
  const price = order.price!;
  if (order.orderType === 'LMT') {
    if (!(buying ? bar.low <= price : bar.high >= price)) return null;
    return buying ? Math.min(price, bar.open) : Math.max(price, bar.open);
  }
  if (!(buying ? bar.high >= price : bar.low <= price)) return null;
  return buying ? Math.max(slipped(price, action, tick), bar.open) : Math.min(slipped(price, action, tick), bar.open);
}

// Where a stop or a target fills: the stop through the market at its price, or at the open past it; the target at its
// price or better. On the bar that filled the entry the path is unknown: the stop fills at its price (the bar reached
// it, the worst is assumed), the target waits for the next bar.
function exitFill(order: LabOrder, bar: Bar, afterEntry: boolean, tick: number): number | null {
  const action = legAction(order.side, order.role);
  // A close at the market: the next open, slipped.
  if (order.orderType === 'MKT') return slipped(bar.open, action, tick);
  const long = order.side === 'LONG';
  const price = order.price!;
  if (order.role === 'stop') {
    if (!(long ? bar.low <= price : bar.high >= price)) return null;
    const through = slipped(price, action, tick);
    if (afterEntry) return through;
    return long ? Math.min(through, bar.open) : Math.max(through, bar.open);
  }
  if (afterEntry) return null;
  if (!(long ? bar.high >= price : bar.low <= price)) return null;
  return long ? Math.max(price, bar.open) : Math.min(price, bar.open);
}

// One bar applied to one stock's working orders: entries first, then the stops of the brackets whose entry has
// filled, then their targets. A stop and a target reached on the same bar: the stop fills, the target goes (the
// pessimistic reading of a path the bar does not tell).
export function fillsOnBar(orders: readonly LabOrder[], bar: Bar, tick: number): BarOutcome {
  let working = [...orders];
  const fills: LedgerFill[] = [];
  const cancelled: LabOrder[] = [];
  const enteredNow = new Set<string>();
  for (const entry of working.filter((o) => o.role === 'entry')) {
    const at = entryFill(entry, bar, tick);
    if (at === null) continue;
    fills.push({ order: entry, price: roundToTick(at, tick), action: legAction(entry.side, entry.role) });
    enteredNow.add(entry.bracket);
    working = working.filter((o) => o !== entry);
  }
  for (const role of ['stop', 'target'] as const) {
    for (const leg of working.filter((o) => o.role === role)) {
      if (!working.includes(leg) || working.some((o) => o.bracket === leg.bracket && o.role === 'entry')) continue;
      const at = exitFill(leg, bar, enteredNow.has(leg.bracket), tick);
      if (at === null) continue;
      fills.push({ order: leg, price: roundToTick(at, tick), action: legAction(leg.side, leg.role) });
      working = working.flatMap((o) => {
        if (o === leg) return [];
        if (o.bracket !== leg.bracket) return [o];
        const left = o.qty - leg.qty;
        if (left > 0) return [{ ...o, qty: left }];
        cancelled.push(o);
        return [];
      });
    }
  }
  return { fills, working, cancelled };
}

// IBKR's fixed pricing on US stocks, in the stock's currency: per share, a dollar at least, a percent of the value at most.
export const commissionOf = (qty: number, price: number): number => Math.min(Math.max(qty * LAB_DEFAULTS.commissionPerShareUsd, LAB_DEFAULTS.commissionMinUsd), (qty * price * LAB_DEFAULTS.commissionMaxPct) / 100);

type Settled = { cash: number; held: Held };

// What a fill does to the cash, in the base currency, and to the shares held.
export function settle(cash: number, held: Held, fill: { action: OrderAction; qty: number; price: number }, fxToBase: number, commission: number): Settled {
  const signed = fill.action === 'BUY' ? fill.qty : -fill.qty;
  return { cash: cash - signed * fill.price * fxToBase - commission, held: applyFill(held, signed, fill.price) };
}

// The cash and the positions at their last prices, in the base currency; a short counts against.
export function navOf(cash: number, positions: readonly Pick<LabPosition, 'symbol' | 'qty' | 'currency'>[], lastPrice: (symbol: string) => number | null, fxToBase: Record<Currency, number>): number {
  return positions.reduce((total, p) => total + p.qty * (lastPrice(p.symbol) ?? 0) * fxToBase[p.currency], cash);
}
