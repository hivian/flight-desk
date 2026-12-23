import { describe, expect, it } from 'vitest';
import type { BrokerExecution } from '../broker/gateway.ts';
import { dayRealized } from './day-trades.ts';

const DAY = Date.UTC(2026, 10, 13);
let n = 0;
const fill = (side: BrokerExecution['side'], qty: number, price: number, minutes: number, symbol = 'SPCX', commission = 0): BrokerExecution => ({
  execId: `x${++n}`, permId: n, orderRef: null, symbol, currency: 'USD', side, qty, price, executedAt: DAY + minutes * 60_000, fxToBase: 1, commission,
});

describe("the day's realized", () => {
  it('matches the day’s sales with the day’s purchases first, not with the position held from before', () => {
    // 200 shares held at 160,48 on average: IBKR would value the day's sales there.
    const history = [fill('BUY', 100, 170, -3000), fill('BUY', 100, 150.96, -2000)];
    const today = [
      fill('BUY', 50, 140.715, 15 * 60), fill('SELL', 50, 139.97, 15 * 60 + 3),
      fill('BUY', 50, 137.7, 17 * 60), fill('SELL', 50, 137.22, 17 * 60 + 8),
      fill('BUY', 50, 137.32, 17 * 60 + 12),
    ];
    // Two round trips of the day: −37,25 and −24.
    expect(dayRealized([...history, ...today], DAY)).toBeCloseTo(-61.25);
  });

  it('values a sale of shares held from before at their average cost, then opens a lot with what is left, net of fees', () => {
    const history = [fill('BUY', 100, 40, -1000, 'AR')];
    // 150 sold: 100 from before at 40, 50 opening a short of the day, bought back at 37.
    const today = [fill('SELL', 150, 38, 60, 'AR', 1.5), fill('BUY', 50, 37, 120, 'AR', 0.5)];
    // −200 on the 100 from before, +50 on the short; the fees of the fills matched: 1,5 and 0,5.
    expect(dayRealized([...history, ...today], DAY)).toBeCloseTo(-200 + 50 - 1.5 - 0.5);
  });

  it('starts the average again when the position was reversed or closed before the day', () => {
    // 10 bought at 100, then 30 sold at 110: short 20 at 110, bought back today at 105.
    const reversed = [fill('BUY', 10, 100, -3000), fill('SELL', 30, 110, -2000)];
    expect(dayRealized([...reversed, fill('BUY', 20, 105, 60)], DAY)).toBeCloseTo(100);
    // Bought at 100 and all sold, then 5 bought at 50: 50 is their cost, not a mean with the first ones.
    const closed = [fill('BUY', 10, 100, -3000), fill('SELL', 10, 90, -2000), fill('BUY', 5, 50, -1000)];
    expect(dayRealized([...closed, fill('SELL', 5, 60, 60)], DAY)).toBeCloseTo(50);
  });

  it('converts each fill at its own rate, and keeps the days before out', () => {
    const before = fill('BUY', 10, 100, -60, 'TSLA');
    const today = [{ ...fill('BUY', 10, 100, 30, 'TSLA'), fxToBase: 0.9 }, { ...fill('SELL', 10, 110, 40, 'TSLA'), fxToBase: 0.9 }];
    expect(dayRealized([before, ...today], DAY)).toBeCloseTo(90);
    expect(dayRealized([before], DAY)).toBe(0);
  });
});
