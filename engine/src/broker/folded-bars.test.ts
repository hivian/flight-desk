import { describe, expect, it } from 'vitest';
import type { Bar } from '../../../shared/schemas.ts';
import { foldBars, foldedPage, foldOf, onFoldedBar } from './folded-bars.ts';

const month = (m: number, open: number, high: number, low: number, close: number): Bar => ({ time: Date.UTC(2026, m, 1), open, high, low, close, volume: 10 });

describe('folded bars', () => {
  it('folds the months quarter by quarter: the first open, the highest high, the lowest low, the last close', () => {
    expect(foldBars([month(0, 10, 12, 9, 11), month(1, 11, 15, 10, 14), month(2, 14, 14, 8, 9), month(3, 9, 10, 7, 8)], foldOf('3M'))).toEqual([
      { time: Date.UTC(2026, 0, 1), open: 10, high: 15, low: 8, close: 9, volume: 30 },
      { time: Date.UTC(2026, 3, 1), open: 9, high: 10, low: 7, close: 8, volume: 10 },
    ]);
  });

  it('folds the months into calendar half-years and years', () => {
    const months = Array.from({ length: 14 }, (_, m) => month(m, 100 + m, 110 + m, 90 + m, 105 + m));
    expect(foldBars(months, foldOf('6M')).map((bar) => [new Date(bar.time).toISOString().slice(0, 7), bar.open, bar.high, bar.low, bar.close, bar.volume])).toEqual([
      ['2026-01', 100, 115, 90, 110, 60],
      ['2026-07', 106, 121, 96, 116, 60],
      ['2027-01', 112, 123, 102, 118, 20],
    ]);
    expect(foldBars(months, foldOf('1Y')).map((bar) => [new Date(bar.time).toISOString().slice(0, 7), bar.open, bar.close, bar.volume])).toEqual([
      ['2026-01', 100, 116, 120],
      ['2027-01', 112, 118, 20],
    ]);
  });

  it('folds the weeks two by two, pairs counted from a fixed Monday, whatever day IBKR stamps a week with', () => {
    const week = (day: number, close: number): Bar => ({ time: Date.UTC(2026, 10, day, 12), open: close - 1, high: close + 1, low: close - 2, close, volume: 10 });
    // Fridays 6, 13, 20 and Monday 23 November 2026: the weeks of the 9th and the 16th make one fortnight.
    expect(foldBars([week(6, 10), week(13, 20), week(20, 30), week(23, 40)], foldOf('2W')).map((bar) => [new Date(bar.time).getUTCDate(), bar.close, bar.volume])).toEqual([
      [6, 10, 10],
      [13, 30, 20],
      [23, 40, 10],
    ]);
  });

  const NYSE = { zone: 'America/New_York', open: 9 * 60 + 30 };
  const minutes = (day: number, from: number, step: number, count: number): Bar[] =>
    // New York in December: UTC-5.
    Array.from({ length: count }, (_, i) => ({ time: Date.UTC(2026, 11, day, 5, from + i * step), open: i, high: i + 1, low: i - 1, close: i, volume: 1 }));
  const clock = (bars: Bar[]) => bars.map((bar) => [new Date(bar.time - 5 * 3_600_000).toISOString().slice(8, 16).replace('T', ' '), bar.volume]);

  it('counts the trader’s own minutes from the opening bell, never across two days', () => {
    const fold = foldOf('45m', NYSE);
    expect(fold.base).toBe('15m');
    // The last quarter of an hour of the pre-market, then the session: 9:30, 10:15…
    const bars = foldBars([...minutes(21, 555, 15, 8), ...minutes(22, 570, 15, 4)], fold);
    expect(clock(bars)).toEqual([['21 09:15', 1], ['21 09:30', 3], ['21 10:15', 3], ['21 11:00', 1], ['22 09:30', 3], ['22 10:15', 1]]);
    expect((['7m', '50m', '90m', '6h'] as const).map((period) => foldOf(period, NYSE).base)).toEqual(['1m', '10m', '30m', '30m']);
  });

  it('counts days of trading, the weekend taking no place but where the market trades on it', () => {
    const day = (d: number): Bar => ({ time: Date.UTC(2026, 11, d), open: 1, high: 1, low: 1, close: 1, volume: 1 });
    // Monday 14 December to Friday 25, without its weekend: ten days, two by two.
    const days = [14, 15, 16, 17, 18, 21, 22, 23, 24, 25].map(day);
    expect(foldBars(days, foldOf('2D')).every((bar, i, all) => bar.volume === 2 || i === 0 || i === all.length - 1)).toBe(true);
    const all = Array.from({ length: 12 }, (_, i) => day(14 + i));
    expect(foldBars(all, foldOf('3D', { zone: 'UTC', open: 0, weekends: true })).slice(1, -1).every((bar) => bar.volume === 3)).toBe(true);
  });

  it('leaves the first bar of a page, maybe cut short, to the page before, which holds it whole', async () => {
    const source = minutes(21, 570, 15, 12);
    const fold = foldOf('45m', NYSE);
    // Pages of seven quarters of an hour, as a source serves them: the oldest starts in the middle of a bar.
    const gateway = { bars: async (_s: string, _p: unknown, to?: number) => source.filter((bar) => to === undefined || bar.time < to).slice(-7) };
    const latest = await foldedPage(gateway, 'NVDA', fold);
    expect(clock(latest)).toEqual([['21 11:00', 3], ['21 11:45', 3]]);
    const older = await foldedPage(gateway, 'NVDA', fold, latest[0]!.time);
    expect(clock(older)).toEqual([['21 10:15', 3]]);
    expect(clock(await foldedPage(gateway, 'NVDA', fold, older[0]!.time))).toEqual([['21 09:30', 3]]);
  });

  it('builds the quarter in progress from its months done and the current one, live', async () => {
    let live: (bar: Bar) => void = () => {};
    const shown: Bar[] = [];
    onFoldedBar(
      { bars: async () => [month(9, 100, 110, 95, 105), month(10, 105, 120, 104, 118)], onBar: (_s, _p, listener) => ((live = listener), () => {}) },
      'NVDA',
      foldOf('3M'),
      (bar) => shown.push(bar),
    );
    await Promise.resolve();
    live(month(10, 105, 125, 104, 122));
    expect(shown.at(-1)).toEqual({ time: Date.UTC(2026, 9, 1), open: 100, high: 125, low: 95, close: 122, volume: 20 });
  });
});
