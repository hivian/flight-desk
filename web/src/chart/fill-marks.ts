import type { TradeFill } from '../../../shared/schemas.ts';

export const FILL_GROUP = 'trade-fills';

export type FillMark = { id: string; timestamp: number; buy: boolean; orders: Pick<TradeFill, 'qty' | 'price'>[] };

// The orders on the bars loaded, one mark per bar and side holding each order at its own execution price, oldest
// first. An order sits on the bar it fell in, the last one starting at or before it; none before the first bar.
export function fillMarks(orders: readonly TradeFill[], bars: readonly { timestamp: number }[]): FillMark[] {
  const marks = new Map<string, FillMark>();
  for (const order of orders) {
    let low = 0;
    let high = bars.length - 1;
    if (high < 0 || order.at < bars[0]!.timestamp) continue;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (bars[mid]!.timestamp <= order.at) low = mid;
      else high = mid - 1;
    }
    const bar = bars[low]!;
    const buy = order.action === 'BUY';
    const id = `${FILL_GROUP}:${bar.timestamp}:${order.action}`;
    const mark = marks.get(id) ?? { id, timestamp: bar.timestamp, buy, orders: [] };
    mark.orders.push({ qty: order.qty, price: order.price });
    marks.set(id, mark);
  }
  return [...marks.values()];
}
