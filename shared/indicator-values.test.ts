import { describe, expect, it } from 'vitest';
import { COMPUTED_INDICATORS, indicatorDefaults, indicatorValues } from './indicator-values.ts';

const DAY = 86_400_000;
const candles = Array.from({ length: 80 }, (_, i) => {
  const close = 100 + 10 * Math.sin(i / 6) + i / 4;
  return { timestamp: Date.UTC(2026, 0, 5) + i * DAY, open: close - 0.5, high: close + 1.5, low: close - 1.5, close, volume: 1000 + (i % 7) * 300 };
});

describe('indicatorValues', () => {
  it('computes every indicator of the chart, one value a candle, with its defaults', () => {
    for (const name of COMPUTED_INDICATORS) {
      // The comparative strength against a benchmark of its own: the stock itself here.
      const values = indicatorValues(name, candles, [], { benchmark: candles })!;
      for (const line of Object.values(values.lines)) expect(line, name).toHaveLength(candles.length);
      expect(Object.keys(values.lines).length + Object.keys(values.summary ?? {}).length, name).toBeGreaterThan(0);
    }
    expect(indicatorValues('PE', candles)).toBeNull();
    // No benchmark, no comparative strength; the stock against itself is a flat 1.
    expect(indicatorValues('RS', candles)!.lines).toEqual({});
    expect(indicatorValues('RS', candles, [], { benchmark: candles })!.lines['Force relative']!.at(-1)).toBe(1);
    expect(indicatorDefaults('RSI')).toEqual([14, 14]);
  });

  it('takes the settings given, as many periods as given for the averages', () => {
    expect(Object.keys(indicatorValues('MA', candles, [10, 20, 50])!.lines)).toEqual(['MM 10', 'MM 20', 'MM 50']);
    const ma = indicatorValues('MA', candles, [3])!.lines['MM 3']!;
    expect(ma.slice(0, 2)).toEqual([null, null]);
    expect(ma[2]).toBeCloseTo((candles[0]!.close + candles[1]!.close + candles[2]!.close) / 3, 4);
    expect(Object.keys(indicatorValues('RSI', candles, [7])!.lines)).toEqual(['RSI', 'Moyenne']);
    const profile = indicatorValues('VRVP', candles)!.summary!;
    expect(profile['Zone de valeur basse']).toBeLessThanOrEqual(profile.POC!);
    expect(profile.POC).toBeLessThanOrEqual(profile['Zone de valeur haute']!);
  });
});
