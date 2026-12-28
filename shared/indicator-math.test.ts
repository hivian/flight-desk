import { describe, expect, it } from 'vitest';
import {
  adrFromDaily,
  anchoredVwap,
  comparativeStrength,
  relativeVolume,
  averageDailyRange,
  bollingerBands,
  averageTrueRange,
  movingAverageConvergence,
  parabolicSar,
  openLineStart,
  periodOpens,
  relativeStrength,
  sessionVwap,
  volumeProfile,
  williamsFractals, elliottWaveOscillator, moneyFlowIndex, donchianChannel, distanceFromHigh, chaikinMoneyFlow,
  volatilityStops,
  adrDistance,
} from './indicator-math.ts';

const PARIS_MORNING = Date.UTC(2026, 10, 3, 9, 0);
const HOUR = 3_600_000;
const bar = (timestamp: number, high: number, low: number, close: number, volume = 100) => ({ timestamp, high, low, close, volume });

describe('sessionVwap', () => {
  it('weights the typical price by volume, and starts over on a new Paris day', () => {
    const vwap = sessionVwap([
      bar(PARIS_MORNING, 12, 9, 9, 100),
      bar(PARIS_MORNING + HOUR, 15, 12, 12, 300),
      bar(PARIS_MORNING + 24 * HOUR, 21, 18, 18, 50),
    ]);
    expect(vwap[0]!.vwap).toBe(10);
    expect(vwap[1]!.vwap).toBe((10 * 100 + 13 * 300) / 400);
    expect(vwap[2]!.vwap).toBe(19);
  });
});

describe('averageTrueRange', () => {
  it('starts with the mean of the first ranges, counts gaps, then smooths', () => {
    const atr = averageTrueRange(
      [bar(0, 11, 9, 10), bar(1, 12, 10, 11), bar(2, 16, 14, 15), bar(3, 15, 14, 14)],
      3,
    );
    expect(atr[1]).toEqual({});
    // Ranges 2, 2, then a gap from 11 to 16: 5.
    expect(atr[2]!.atr).toBe(3);
    expect(atr[3]!.atr).toBeCloseTo((3 * 2 + 1) / 3);
  });
});

describe('relativeStrength', () => {
  it('is 100 when the price only rises, 50 when gains and losses balance, and averages itself', () => {
    const rising = [10, 11, 12, 13, 14].map((close, i) => bar(i, close, close, close));
    expect(relativeStrength(rising, 3, 2).map((r) => r.rsi)).toEqual([undefined, undefined, undefined, 100, 100]);
    expect(relativeStrength(rising, 3, 2)[4]!.rsiMa).toBe(100);
    const balanced = [10, 11, 10, 11, 10].map((close, i) => bar(i, close, close, close));
    expect(relativeStrength(balanced, 4, 1)[4]!.rsi).toBe(50);
  });
});

describe('averageDailyRange', () => {
  it('averages each Paris day high against its low, gathering intraday bars first', () => {
    const adr = averageDailyRange(
      [
        bar(PARIS_MORNING, 102, 100, 101),
        bar(PARIS_MORNING + HOUR, 104, 101, 103),
        bar(PARIS_MORNING + 24 * HOUR, 110, 100, 105),
      ],
      2,
    );
    expect(adr[1]).toEqual({});
    // Day one: 104 / 100, day two: 110 / 100.
    expect(adr[2]!.adr).toBeCloseTo(7);
  });
});

describe('periodOpens', () => {
  it('keeps the first open of each Paris day, Monday week, month and year', () => {
    const tuesday = Date.UTC(2026, 10, 3, 9);
    const candles = [tuesday, tuesday + HOUR, tuesday + 24 * HOUR, Date.UTC(2026, 10, 9, 9), Date.UTC(2026, 11, 1, 9)].map((timestamp, i) => ({
      ...bar(timestamp, 0, 0, 0),
      open: 100 + i,
    }));
    const opens = periodOpens(candles);
    // Nothing says the first bar opened its day, let alone its year: left out until a period starts in the data.
    expect(opens.map((o) => o.day)).toEqual([undefined, undefined, 102, 103, 104]);
    expect(opens.map((o) => o.week)).toEqual([undefined, undefined, undefined, 103, 104]);
    expect(opens.map((o) => o.month)).toEqual([undefined, undefined, undefined, undefined, 104]);
    expect(opens.map((o) => o.year)).toEqual([undefined, undefined, undefined, undefined, undefined]);
    expect(opens.map((o) => o.pday)).toEqual([undefined, undefined, undefined, 102, 103]);
    expect(opens.map((o) => o.pweek)).toEqual([undefined, undefined, undefined, undefined, 103]);
    // A current open's line starts with its period; the open before starts where it happened, a period earlier.
    expect(openLineStart(opens, 'month', 4)).toBe(4);
    expect(openLineStart(opens, 'pday', 4)).toBe(3);
    expect(openLineStart(opens, 'pweek', 4)).toBe(3);
  });

  it('reads from the daily bars the opens of the periods that began before the first bar', () => {
    const day = (y: number, m: number, d: number, open: number) => ({ ...bar(Date.UTC(y, m, d), 0, 0, 0), open });
    const daily = [day(2024, 11, 31, 1), day(2025, 0, 2, 2), day(2025, 11, 31, 3), day(2026, 0, 2, 4), day(2026, 9, 30, 5), day(2026, 10, 2, 6), day(2026, 10, 3, 7)];
    const [now] = periodOpens([{ ...bar(Date.UTC(2026, 10, 3, 15), 0, 0, 0), open: 99 }], daily);
    expect(now).toEqual({ day: 7, pday: 6, week: 6, pweek: 5, month: 6, pmonth: 5, year: 4, pyear: 2 });
    // The daily bars' own first period is no better known.
    expect(periodOpens([{ ...bar(Date.UTC(2026, 10, 3, 15), 0, 0, 0), open: 99 }], daily.slice(3))[0]!.year).toBeUndefined();
  });

  it('takes the first day of a stock listed during the year for the open of its year, month and week, once told it is its first', () => {
    const day = (m: number, d: number, open: number) => ({ ...bar(Date.UTC(2026, m, d), 0, 0, 0), open });
    // Listed on Friday 12 June 2026 at 150.
    const daily = [day(5, 12, 150), day(5, 15, 161), day(6, 1, 170), day(6, 2, 171)];
    const hour = [{ ...bar(Date.UTC(2026, 6, 2, 15), 0, 0, 0), open: 99 }];
    expect(periodOpens(hour, daily, true)).toEqual([{ day: 171, pday: 170, week: 170, pweek: 161, month: 170, pmonth: 150, year: 150 }]);
    expect(periodOpens(hour, daily)[0]!.year).toBeUndefined();
    // On its own daily chart, from its first day on; no year before it.
    const opens = periodOpens(daily, daily, true);
    expect(opens.map((o) => o.year)).toEqual([150, 150, 150, 150]);
    expect(opens[0]).toEqual({ day: 150, week: 150, month: 150, year: 150 });
    expect(opens.at(-1)).not.toHaveProperty('pyear');
  });
});

describe('adrFromDaily', () => {
  it('gives each intraday bar the ADR of its day, from the daily bars', () => {
    const DAY = 24 * HOUR;
    const daily = [bar(PARIS_MORNING, 104, 100, 0), bar(PARIS_MORNING + DAY, 110, 100, 0)];
    const intraday = [bar(PARIS_MORNING + 2 * HOUR, 0, 0, 0), bar(PARIS_MORNING + DAY + HOUR, 0, 0, 0)];
    expect(adrFromDaily(intraday, daily, 1).map((r) => r.adr)).toEqual([expect.closeTo(4), expect.closeTo(10)]);
  });
});

describe('volumeProfile', () => {
  const candle = (open: number, high: number, low: number, close: number, volume: number) => ({ timestamp: 0, open, high, low, close, volume });

  it('spreads each bar over the rows it covers, buying or selling by its close, and finds the POC and the value area', () => {
    // Rows of 1 from 10 to 14.
    const profile = volumeProfile(
      [candle(10, 12, 10, 12, 200), candle(12, 12, 11, 11, 100), candle(13, 14, 13, 14, 50)],
      4,
      0.7,
    )!;
    expect(profile.low).toBe(10);
    expect(profile.step).toBe(1);
    expect(profile.up).toEqual([100, 100, 0, 50]);
    expect(profile.down).toEqual([0, 100, 0, 0]);
    expect(profile.poc).toBe(1);
    // 200 of 350 at the POC, then the row below (100) beats the one above (0): 300, past 70 %.
    expect(profile.valueArea).toEqual([0, 1]);
  });

  it('has nothing to show without volume', () => {
    expect(volumeProfile([candle(10, 11, 9, 10, 0)], 10, 0.7)).toBeNull();
  });
});

describe('bollingerBands', () => {
  const close = (value: number) => ({ timestamp: 0, high: value, low: value, close: value });

  it('surrounds the average of the closes with the population standard deviation, once the period is filled', () => {
    const bands = bollingerBands([2, 4, 4, 4, 5, 5, 7, 9].map(close), 8, 2);
    expect(bands[6]).toEqual({});
    expect(bands[7]).toEqual({ up: 9, mid: 5, dn: 1 });
  });
});

describe('williamsFractals', () => {
  const hl = (high: number, low: number) => ({ timestamp: 0, high, low, close: (high + low) / 2 });

  it('marks a high above the bars on each side, and a low below them', () => {
    const bars = [hl(10, 8), hl(11, 7), hl(13, 9), hl(12, 6), hl(11, 8), hl(10, 9), hl(12, 9)];
    const fractals = williamsFractals(bars, 2);
    expect(fractals[2]).toEqual({ high: 13 });
    expect(fractals[3]).toEqual({ low: 6 });
    expect(fractals.filter((f) => f.high !== undefined || f.low !== undefined)).toHaveLength(2);
  });

  it('waits for the bars after it, and ignores a high only matched', () => {
    const bars = [hl(10, 8), hl(11, 7), hl(13, 9), hl(13, 8), hl(11, 8)];
    expect(williamsFractals(bars, 2)).toEqual([{}, {}, {}, {}, {}]);
    expect(williamsFractals(bars, 1)[2]).toEqual({});
  });
});

describe('movingAverageConvergence', () => {
  it("is TradingView's MACD: averages seeded with their simple mean, the histogram MACD less signal, not twice it", () => {
    const macd = movingAverageConvergence([1, 2, 4, 8, 16, 32].map((close, i) => bar(i, close, close, close)), 2, 3, 2);
    expect(macd[1]).toEqual({});
    // The fast average seeded at 1.5, then (2 × 4 + 1.5) / 3; the slow one seeded at (1 + 2 + 4) / 3.
    expect(macd[2]).toEqual({ dif: expect.closeTo(19 / 6 - 7 / 3, 9) });
    expect(macd[3]!.dea).toBeCloseTo((macd[2]!.dif! + macd[3]!.dif!) / 2, 9);
    expect(macd[5]!.dif).toBeCloseTo(4.3071, 4);
    expect(macd[5]!.dea).toBeCloseTo(3.4774, 4);
    expect(macd[5]!.macd).toBeCloseTo(macd[5]!.dif! - macd[5]!.dea!, 9);
  });
});

describe('parabolicSar', () => {
  it("is TradingView's: trend from the first two closes, the stop held under the two bars before, a cross turning it to the extreme", () => {
    const sar = parabolicSar([bar(0, 10, 9, 9.5), bar(1, 11, 10, 10.5), bar(2, 12, 11, 11.5), bar(3, 13, 12, 12.5), bar(4, 12.5, 8, 8.5)], 0.02, 0.02, 0.2);
    // Rising from the low before; held at 9 by the lows; 9 + 0.04 × (12 − 9) once two new highs raised the factor;
    // the drop under it turns the trend, the stop at the highest high, 13.
    expect(sar.map((s) => s.sar)).toEqual([undefined, 9, 9, expect.closeTo(9.12, 9), 13]);
  });
});

describe('anchoredVwap', () => {
  it('weights the typical price by volume from its anchor on, nothing before', () => {
    const vwap = anchoredVwap([bar(PARIS_MORNING, 9, 6, 6), bar(PARIS_MORNING + HOUR, 12, 9, 9, 100), bar(PARIS_MORNING + 2 * HOUR, 15, 12, 12, 300)], 1);
    expect(vwap.map((v) => v && v.vwap)).toEqual([null, 10, (10 * 100 + 13 * 300) / 400]);
    // The deviation of the typical prices around the average, weighted by volume: 10 and 13, weights 100 and 300.
    expect(vwap[2]!.sigma).toBeCloseTo(Math.sqrt(151.75 - 12.25 * 12.25), 6);
    expect(vwap[1]!.sigma).toBe(0);
  });
});

describe('relativeVolume', () => {
  const DAY = 24 * HOUR;
  it('on daily bars, against the average of the bars before', () => {
    const rvol = relativeVolume([bar(0, 1, 1, 1, 100), bar(DAY, 1, 1, 1, 300), bar(2 * DAY, 1, 1, 1, 400)], 2, false);
    expect(rvol.map((r) => r.rvol)).toEqual([undefined, undefined, 2]);
  });

  it('within the day, against the same time of day in the sessions before', () => {
    const rvol = relativeVolume(
      [bar(PARIS_MORNING, 1, 1, 1, 1000), bar(PARIS_MORNING + HOUR, 1, 1, 1, 100), bar(PARIS_MORNING + DAY, 1, 1, 1, 500), bar(PARIS_MORNING + DAY + HOUR, 1, 1, 1, 300)],
      20,
      true,
    );
    // The second open against the first open, the second hour against the first hour.
    expect(rvol.map((r) => r.rvol)).toEqual([undefined, undefined, 0.5, 3]);
  });
});

describe('comparativeStrength', () => {
  it('divides the close by the benchmark close at or before it, with its average', () => {
    const stock = [bar(1, 1, 1, 10), bar(2, 1, 1, 12), bar(3, 1, 1, 15)];
    const index = [bar(1, 1, 1, 100), bar(2, 1, 1, 100)];
    const rs = comparativeStrength(stock, index, 2);
    expect(rs).toEqual([{ rs: 0.1 }, { rs: 0.12, rsMa: 0.11 }, { rs: 0.15, rsMa: (0.12 + 0.15) / 2 }]);
    // Before the benchmark's first bar: nothing.
    expect(comparativeStrength([bar(0, 1, 1, 10)], index, 2)).toEqual([{}]);
  });
});

describe('elliottWaveOscillator', () => {
  const candle = (close: number, i: number) => ({ timestamp: i, open: close, high: close, low: close, close, volume: 1 });
  it('is the fast average of the close less the slow one, once the slow one has its bars', () => {
    const flat = Array.from({ length: 10 }, (_, i) => candle(100, i));
    expect(elliottWaveOscillator(flat, 2, 4).map((r) => r.ewo)).toEqual([undefined, undefined, undefined, 0, 0, 0, 0, 0, 0, 0]);
    const rising = Array.from({ length: 6 }, (_, i) => candle(100 + i, i));
    // Closes 100…105: at the last bar the 2-average is 104.5, the 4-average 103.5.
    expect(elliottWaveOscillator(rising, 2, 4).at(-1)!.ewo).toBeCloseTo(1);
  });
  it('draws its bands at a share of the extreme over the window, each side only once the oscillator went there', () => {
    // Up 100…105 then down to 97: the oscillator peaks at 1, then falls under zero.
    const closes = [100, 101, 102, 103, 104, 105, 103, 101, 99, 97];
    const rows = elliottWaveOscillator(closes.map((c, i) => candle(c, i)), 2, 4, 20, 60);
    expect(rows[5]!.upper).toBeCloseTo(0.6);
    expect(rows[5]!.lower).toBeUndefined();
    const last = rows.at(-1)!;
    expect(last.ewo).toBeLessThan(0);
    expect(last.upper).toBeCloseTo(0.6);
    expect(last.lower).toBeCloseTo(Math.min(...rows.map((r) => r.ewo ?? 0)) * 0.6);
    // No window, no bands.
    expect(elliottWaveOscillator(closes.map((c, i) => candle(c, i)), 2, 4).at(-1)).toEqual({ ewo: last.ewo });
  });
});

describe('donchianChannel, distanceFromHigh and chaikinMoneyFlow', () => {
  const bar = (high: number, low: number, close: number, volume: number, i: number) => ({ timestamp: i, open: close, high, low, close, volume });
  it('takes the highest high and the lowest low of the window, and their middle', () => {
    const bars = [bar(10, 8, 9, 1, 0), bar(12, 9, 11, 1, 1), bar(11, 7, 8, 1, 2)];
    expect(donchianChannel(bars, 2).map((r) => r.upper)).toEqual([undefined, 12, 12]);
    expect(donchianChannel(bars, 2).map((r) => r.lower)).toEqual([undefined, 8, 7]);
    expect(donchianChannel(bars, 2)[2]!.middle).toBe(9.5);
  });
  it('places the close under the highest high of the window, in percent, 0 at a new high', () => {
    const bars = [bar(100, 90, 100, 1, 0), bar(110, 100, 110, 1, 1), bar(105, 95, 99, 1, 2)];
    expect(distanceFromHigh(bars, 3).map((r) => r.dist)).toEqual([0, 0, expect.closeTo(-10, 6)]);
  });
  it('sums the close’s place in the bar times its volume over the window, over the volume', () => {
    // A close at the high (+1) on 100 shares, one at the low (−1) on 300: (100 − 300) / 400.
    const bars = [bar(10, 8, 10, 100, 0), bar(10, 8, 8, 300, 1)];
    expect(chaikinMoneyFlow(bars, 2).map((r) => r.cmf)).toEqual([undefined, -0.5]);
    // A bar with no range counts for nothing.
    expect(chaikinMoneyFlow([bar(10, 10, 10, 100, 0)], 1)[0]!.cmf).toBe(0);
  });
});

describe('moneyFlowIndex', () => {
  const candle = (close: number, volume: number, i: number) => ({ timestamp: i, open: close, high: close, low: close, close, volume });
  it('reads 100 while money only flows in, 0 while it only flows out, and the mix in between', () => {
    const rising = Array.from({ length: 6 }, (_, i) => candle(100 + i, 10, i));
    expect(moneyFlowIndex(rising, 3).map((r) => r.mfi)).toEqual([undefined, undefined, undefined, 100, 100, 100]);
    const falling = Array.from({ length: 5 }, (_, i) => candle(100 - i, 10, i));
    expect(moneyFlowIndex(falling, 3).at(-1)!.mfi).toBe(0);
    // Up 101 then down 100 then up 101 on equal volumes: inflow 202, outflow 100 over three bars.
    const mixed = [candle(100, 10, 0), candle(101, 10, 1), candle(100, 10, 2), candle(101, 10, 3)];
    expect(moneyFlowIndex(mixed, 3).at(-1)!.mfi).toBeCloseTo(100 - 100 / (1 + 202 / 100));
  });
});

describe('volatilityStops and adrDistance', () => {
  const bar = (high: number, low: number, close: number, i: number) => ({ timestamp: i, open: close, high, low, close, volume: 1 });
  it('puts a long’s stop a multiple of the measure under the low, a short’s over the high', () => {
    const bars = [bar(110, 100, 105, 0), bar(112, 104, 110, 1)];
    expect(volatilityStops(bars, [undefined, 2], 1.5)).toEqual([{}, { long: 101, short: 115 }]);
  });
  it('turns an ADR in percent into a price, from each bar’s close', () => {
    const bars = [bar(110, 100, 200, 0), bar(110, 100, 100, 1)];
    expect(adrDistance(bars, [{}, { adr: 4 }])).toEqual([undefined, 4]);
  });
});
