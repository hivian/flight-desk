import type { BrokerExecution } from '../broker/gateway.ts';

// The day's realized as the trader made the trades: a sale of the day is matched first with the day's own purchases (the
// first bought, the first sold), a purchase with the day's own sales; only past them does a fill reach the position held
// from before, at its average cost. IBKR's figure values every sale at the average cost of the whole position instead,
// so a round trip made inside a position held since a dearer purchase realizes that purchase's loss.
//
// In the base currency, net of the fees of the fills matched, each fill at its own rate.
type Lot = { qty: number; price: number; feePerShare: number };
type Held = { qty: number; average: number };

const signOf = (fill: Pick<BrokerExecution, 'side'>) => (fill.side === 'BUY' ? 1 : -1);
const feePerShare = (fill: BrokerExecution) => (fill.commission ?? 0) / fill.qty;

// The position before the day, at its average cost, as IBKR keeps it: a purchase raises or lowers the average, a sale
// leaves it, a reversal starts it again at its price.
function heldBefore(fills: readonly BrokerExecution[]): Held {
  const held: Held = { qty: 0, average: 0 };
  for (const fill of fills) {
    const qty = signOf(fill) * fill.qty;
    if (held.qty === 0 || Math.sign(held.qty) === Math.sign(qty)) {
      held.average = (held.average * Math.abs(held.qty) + fill.price * Math.abs(qty)) / (Math.abs(held.qty) + Math.abs(qty));
      held.qty += qty;
      continue;
    }
    held.qty += qty;
    if (held.qty === 0) held.average = 0;
    else if (Math.sign(held.qty) === Math.sign(qty)) held.average = fill.price;
  }
  return held;
}

export function dayRealized(executions: readonly BrokerExecution[], dayStart: number): number {
  const bySymbol = new Map<string, BrokerExecution[]>();
  for (const fill of executions) bySymbol.set(fill.symbol, [...(bySymbol.get(fill.symbol) ?? []), fill]);
  let pnl = 0;
  for (const fills of bySymbol.values()) {
    const sorted = fills.toSorted((a, b) => a.executedAt - b.executedAt);
    const today = sorted.filter((fill) => fill.executedAt >= dayStart);
    if (today.length === 0) continue;
    const old = heldBefore(sorted.filter((fill) => fill.executedAt < dayStart));
    const lots: Lot[] = [];
    for (const fill of today) {
      const fee = feePerShare(fill);
      let remaining = signOf(fill) * fill.qty;
      // The day's own lots first, the first bought the first sold.
      while (remaining !== 0 && lots.length > 0 && Math.sign(lots[0]!.qty) !== Math.sign(remaining)) {
        const lot = lots[0]!;
        const taken = Math.min(Math.abs(remaining), Math.abs(lot.qty));
        const direction = Math.sign(lot.qty);
        pnl += direction * taken * (fill.price - lot.price) * fill.fxToBase - taken * (lot.feePerShare + fee);
        lot.qty -= direction * taken;
        remaining += direction * taken;
        if (lot.qty === 0) lots.shift();
      }
      // Then the position held from before, at its average cost.
      if (remaining !== 0 && old.qty !== 0 && Math.sign(old.qty) !== Math.sign(remaining)) {
        const direction = Math.sign(old.qty);
        const taken = Math.min(Math.abs(remaining), Math.abs(old.qty));
        pnl += direction * taken * (fill.price - old.average) * fill.fxToBase - taken * fee;
        old.qty -= direction * taken;
        remaining += direction * taken;
      }
      // What is left opens a lot of the day.
      if (remaining !== 0) lots.push({ qty: remaining, price: fill.price, feePerShare: fee });
    }
  }
  return pnl;
}
