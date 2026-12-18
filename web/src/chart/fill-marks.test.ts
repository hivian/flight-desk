import { describe, expect, it } from 'vitest';
import { fillMarks } from './fill-marks.ts';

const bars = [100, 200, 300].map((timestamp) => ({ timestamp }));

describe('fillMarks', () => {
  it('puts an order on the bar it fell in, none before the first bar', () => {
    const marks = fillMarks(
      [
        { at: 50, action: 'BUY', qty: 1, price: 9 },
        { at: 200, action: 'BUY', qty: 1, price: 10 },
        { at: 299, action: 'SELL', qty: 1, price: 11 },
        { at: 999, action: 'SELL', qty: 1, price: 12 },
      ],
      bars,
    );
    expect(marks.map((m) => [m.timestamp, m.buy, m.orders.length])).toEqual([
      [200, true, 1],
      [200, false, 1],
      [300, false, 1],
    ]);
  });

  it('keeps each order of a bar at its own execution price, oldest first', () => {
    const [mark, ...rest] = fillMarks(
      [
        { at: 110, action: 'BUY', qty: 25, price: 228.34 },
        { at: 150, action: 'BUY', qty: 10, price: 231.11 },
      ],
      bars,
    );
    expect(rest).toEqual([]);
    expect(mark!.orders).toEqual([
      { qty: 25, price: 228.34 },
      { qty: 10, price: 231.11 },
    ]);
  });
});
