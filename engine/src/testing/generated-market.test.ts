import { describe, expect, it } from 'vitest';
import type { Period } from '../../../shared/schemas.ts';
import { zonedParts } from '../../../shared/time.ts';
import { CONTRACTS } from './ibkr-double.ts';
import { barTimes, generatedBars } from './generated-market.ts';

// A Sunday noon: the last session is Friday's.
const NOW = Date.UTC(2026, 11, 20, 12, 0);
const weekday = (time: number, zone = 'UTC') => zonedParts(time, zone).weekday; // 0 Monday … 6 Sunday
const minutes = (time: number, zone: string) => {
  const { hour, minute } = zonedParts(time, zone);
  return hour * 60 + minute;
};

describe('the generated market\'s calendar', () => {
  it('puts no stock, index or future bar on a weekend, daily, weekly or monthly', () => {
    for (const { symbol } of CONTRACTS.filter((each) => each.exchange !== 'ZEROHASH')) {
      for (const period of ['1D', '1W', '2W', '1M', '3M', '1Y'] as Period[]) {
        const weekend = generatedBars(symbol, period, NOW).filter((bar) => weekday(bar.time) >= 5);
        expect(weekend, `${symbol} ${period}`).toEqual([]);
      }
    }
    const daily = generatedBars('AAPL', '1D', NOW);
    expect(new Date(daily.at(-1)!.time).toISOString()).toBe('2026-12-18T00:00:00.000Z');
    expect(generatedBars('AAPL', '1W', NOW).every((bar) => weekday(bar.time) === 0)).toBe(true);
  });

  it('keeps the intraday bars on weekdays within each market\'s hours', () => {
    const within = (symbol: string, period: Period, zone: string, from: number, to: number) => {
      const bars = generatedBars(symbol, period, NOW);
      expect(bars.filter((bar) => weekday(bar.time, zone) >= 5 || minutes(bar.time, zone) < from || minutes(bar.time, zone) >= to), `${symbol} ${period}`).toEqual([]);
      return bars;
    };
    // On the clock, the regular session's: its first hour stamped 9:00, its last 15:00.
    const us = within('AAPL', '1h', 'America/New_York', 9 * 60, 16 * 60);
    expect(minutes(us.at(-1)!.time, 'America/New_York')).toBe(15 * 60);
    within('AIR', '5m', 'Europe/Paris', 9 * 60, 17 * 60 + 30);
    within('SPX.IND', '15m', 'America/New_York', 9 * 60 + 30, 16 * 60);
    const future = within('ES1!', '1h', 'America/Chicago', 0, 24 * 60);
    expect(future.filter((bar) => minutes(bar.time, 'America/Chicago') === 16 * 60)).toEqual([]);
    // Bars follow one another in time, none twice.
    expect(us.every((bar, i) => i === 0 || bar.time > us[i - 1]!.time)).toBe(true);
  });

  it('trades a cryptocurrency all week, and gives a closed market\'s last session as its latest bar', () => {
    expect(generatedBars('BTC.USD', '1D', NOW).at(-1)!.time).toBe(Date.UTC(2026, 11, 20));
    // Sunday noon: Friday's last minute of the session (15:59 in New York); Thursday 18:00 in Paris: Airbus's 17:29.
    expect(barTimes('AAPL', '1m', NOW, 1)).toEqual([Date.UTC(2026, 11, 18, 20, 59)]);
    expect(barTimes('AIR', '1m', Date.UTC(2026, 11, 18, 17, 0), 1)).toEqual([Date.UTC(2026, 11, 18, 16, 29)]);
  });
});
