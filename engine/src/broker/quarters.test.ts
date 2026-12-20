import { describe, expect, it } from 'vitest';
import type { Bar } from '../../../shared/schemas.ts';
import { foldBars, onFoldedBar } from './quarters.ts';

const month = (m: number, open: number, high: number, low: number, close: number): Bar => ({ time: Date.UTC(2026, m, 1), open, high, low, close, volume: 10 });

describe('quarters', () => {
  it('folds the months quarter by quarter: the first open, the highest high, the lowest low, the last close', () => {
    expect(foldBars([month(0, 10, 12, 9, 11), month(1, 11, 15, 10, 14), month(2, 14, 14, 8, 9), month(3, 9, 10, 7, 8)], '3M')).toEqual([
      { time: Date.UTC(2026, 0, 1), open: 10, high: 15, low: 8, close: 9, volume: 30 },
      { time: Date.UTC(2026, 3, 1), open: 9, high: 10, low: 7, close: 8, volume: 10 },
    ]);
  });

  it('folds the months into calendar half-years and years', () => {
    const months = Array.from({ length: 14 }, (_, m) => month(m, 100 + m, 110 + m, 90 + m, 105 + m));
    expect(foldBars(months, '6M').map((bar) => [new Date(bar.time).toISOString().slice(0, 7), bar.open, bar.high, bar.low, bar.close, bar.volume])).toEqual([
      ['2026-01', 100, 115, 90, 110, 60],
      ['2026-07', 106, 121, 96, 116, 60],
      ['2027-01', 112, 123, 102, 118, 20],
    ]);
    expect(foldBars(months, '1Y').map((bar) => [new Date(bar.time).toISOString().slice(0, 7), bar.open, bar.close, bar.volume])).toEqual([
      ['2026-01', 100, 116, 120],
      ['2027-01', 112, 118, 20],
    ]);
  });

  it('folds the weeks two by two, pairs counted from a fixed Monday, whatever day IBKR stamps a week with', () => {
    const week = (day: number, close: number): Bar => ({ time: Date.UTC(2026, 10, day, 12), open: close - 1, high: close + 1, low: close - 2, close, volume: 10 });
    // Fridays 6, 13, 20 and Monday 23 November 2026: the weeks of the 9th and the 16th make one fortnight.
    expect(foldBars([week(6, 10), week(13, 20), week(20, 30), week(23, 40)], '2W').map((bar) => [new Date(bar.time).getUTCDate(), bar.close, bar.volume])).toEqual([
      [6, 10, 10],
      [13, 30, 20],
      [23, 40, 10],
    ]);
  });

  it('builds the quarter in progress from its months done and the current one, live', async () => {
    let live: (bar: Bar) => void = () => {};
    const shown: Bar[] = [];
    onFoldedBar(
      { bars: async () => [month(9, 100, 110, 95, 105), month(10, 105, 120, 104, 118)], onBar: (_s, _p, listener) => ((live = listener), () => {}) },
      'NVDA',
      '3M',
      (bar) => shown.push(bar),
    );
    await Promise.resolve();
    live(month(10, 105, 125, 104, 122));
    expect(shown.at(-1)).toEqual({ time: Date.UTC(2026, 9, 1), open: 100, high: 125, low: 95, close: 122, volume: 20 });
  });
});
