import { describe, expect, it } from 'vitest';
import type { TradeSummary } from '../../../shared/schemas.ts';
import { monthCalendar, monthOf, shiftMonth, totalR } from './calendar.ts';

const closed = (id: string, closedAt: number | null, pnl: number | null, r: number | null = null) =>
  ({ id, closedAt, pnl, r }) as TradeSummary;
const paris = (day: number, hour: number) => Date.UTC(2026, 10, day, hour - 1);

describe('monthCalendar', () => {
  // November 2026 starts on a Sunday: its first trading week starts Monday the 2nd.
  const trades = [
    closed('a', paris(3, 10), 120, 1.2),
    closed('b', paris(3, 23), -40, -0.5),
    closed('c', paris(5, 16), 300),
    closed('open', null, null),
    closed('october', Date.UTC(2026, 9, 30, 12), 999, 9),
  ];
  const calendar = monthCalendar(trades, { year: 2026, month: 10 });

  it('lays the trading days out Monday to Friday, skipping a first week with none of the month', () => {
    expect(calendar.weeks[0]!.days.map((d) => d.day)).toEqual([2, 3, 4, 5, 6]);
    expect(calendar.weeks.at(-1)!.days.map((d) => [d.day, d.inMonth])).toEqual([
      [30, true],
      [1, false],
      [2, false],
      [3, false],
      [4, false],
    ]);
  });

  it('totals the closed trades of each Paris day, its week and the month, R only where there is one', () => {
    const [, tuesday, , thursday] = calendar.weeks[0]!.days;
    expect(tuesday!.total).toMatchObject({ pnl: 80, r: expect.closeTo(0.7) });
    expect(thursday!.total).toMatchObject({ pnl: 300, r: null });
    expect(calendar.weeks[0]!.total).toMatchObject({ pnl: 380 });
    expect(calendar.total!.trades.map((t) => t.id)).toEqual(['a', 'b', 'c']);
  });

  it('counts a fill landing on a Saturday in Paris, after the American close, with its Friday', () => {
    const late = monthCalendar([closed('late', paris(7, 1), 50)], { year: 2026, month: 10 });
    expect(late.weeks[0]!.days[4]!.total).toMatchObject({ pnl: 50 });
    expect(late.total).toMatchObject({ pnl: 50 });
  });

  it('crowns the best day of a week with more than one traded day', () => {
    expect(calendar.weeks[0]!.days.filter((d) => d.bestOfWeek).map((d) => d.day)).toEqual([5]);
  });
});

describe('months', () => {
  it('reads the Paris month and moves across years', () => {
    expect(monthOf(Date.UTC(2026, 9, 31, 23, 30))).toEqual({ year: 2026, month: 10 });
    expect(shiftMonth({ year: 2026, month: 0 }, -1)).toEqual({ year: 2025, month: 11 });
  });
});

describe('totalR', () => {
  it('sums the R of the trades that have one, and none without any', () => {
    expect(totalR([{ r: 1 }, { r: null }, { r: -0.5 }])).toBe(0.5);
    expect(totalR([{ r: null }])).toBeNull();
  });
});
