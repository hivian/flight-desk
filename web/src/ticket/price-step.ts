import { snapToTick, type TickRule } from '../../../shared/risk.ts';

// A thumb's step on a price: a round figure (1, 2 or 5) near a thousandth of it, a tick at least.
export function stepPrice(price: number, direction: 1 | -1, tickOf: TickRule): number {
  const share = price / 1000;
  const power = 10 ** Math.floor(Math.log10(share));
  const step = Math.max(tickOf(price), ([5, 2].find((n) => n * power <= share) ?? 1) * power);
  const next = snapToTick(price + direction * step, tickOf);
  return next > 0 ? next : price;
}
