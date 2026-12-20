import { describe, expect, it } from 'vitest';
import type { Period } from '../../../shared/schemas.ts';
import { zonedParts } from '../../../shared/time.ts';
import { barTimes, history, UNIVERSE } from './demo-bars.ts';

// A Sunday noon: the last session is Friday's.
const NOW = Date.UTC(2026, 11, 20, 12, 0);
const fixture = (symbol: string) => UNIVERSE.find((f) => f.symbol === symbol)!;
const weekday = (time: number, zone = 'UTC') => zonedParts(time, zone).weekday; // 0 Monday … 6 Sunday
const minutes = (time: number, zone: string) => {
  const { hour, minute } = zonedParts(time, zone);
  return hour * 60 + minute;
};

describe('the simulated market\'s calendar', () => {
  it('puts no stock, index or future bar on a weekend, daily, weekly or monthly', () => {
    for (const f of UNIVERSE.filter((each) => each.exchange !== 'ZEROHASH')) {
      for (const period of ['1D', '1W', '2W', '1M', '3M', '1Y'] as Period[]) {
        const weekend = history(f, period, NOW).filter((bar) => weekday(bar.time) >= 5);
        expect(weekend, `${f.symbol} ${period}`).toEqual([]);
      }
    }
    const daily = history(fixture('AAPL'), '1D', NOW);
    expect(new Date(daily.at(-1)!.time).toISOString()).toBe('2026-12-18T00:00:00.000Z');
    expect(history(fixture('AAPL'), '1W', NOW).every((bar) => weekday(bar.time) === 0)).toBe(true);
  });

  it('keeps the intraday bars on weekdays within each market\'s hours', () => {
    const within = (symbol: string, period: Period, zone: string, from: number, to: number) => {
      const bars = history(fixture(symbol), period, NOW);
      expect(bars.filter((bar) => weekday(bar.time, zone) >= 5 || minutes(bar.time, zone) < from || minutes(bar.time, zone) >= to), `${symbol} ${period}`).toEqual([]);
      return bars;
    };
    const us = within('AAPL', '1h', 'America/New_York', 4 * 60, 20 * 60);
    expect(minutes(us.at(-1)!.time, 'America/New_York')).toBe(19 * 60);
    within('AIR', '5m', 'Europe/Paris', 9 * 60, 17 * 60 + 30);
    within('SPX.IND', '15m', 'America/New_York', 9 * 60 + 30, 16 * 60);
    const future = within('ES1!', '1h', 'America/Chicago', 0, 24 * 60);
    expect(future.filter((bar) => minutes(bar.time, 'America/Chicago') === 16 * 60)).toEqual([]);
    // Bars follow one another in time, none twice.
    expect(us.every((bar, i) => i === 0 || bar.time > us[i - 1]!.time)).toBe(true);
  });

  it('trades a cryptocurrency all week, and gives a closed market\'s last session as its latest bar', () => {
    expect(history(fixture('BTC.USD'), '1D', NOW).at(-1)!.time).toBe(Date.UTC(2026, 11, 20));
    // Sunday noon: Friday's last minute of after-hours (19:59 in New York); Thursday 18:00 in Paris: Airbus's 17:29.
    expect(barTimes(fixture('AAPL'), '1m', NOW, 1)).toEqual([Date.UTC(2026, 11, 19, 0, 59)]);
    expect(barTimes(fixture('AIR'), '1m', Date.UTC(2026, 11, 18, 17, 0), 1)).toEqual([Date.UTC(2026, 11, 18, 16, 29)]);
  });
});
