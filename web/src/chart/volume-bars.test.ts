import { describe, expect, it } from 'vitest';
import { classifyVolume, type VolumeBarsSettings } from '../../../shared/volume-classes.ts';

const settings: VolumeBarsSettings = { maLength: 4, lookback: 3, minVolume: 0, highRelative: 2, lowRelative: 0.25 };
const bar = (volume: number, range = 2, up = true) => ({ open: up ? 10 : 10 + range / 2, close: up ? 10 + range / 2 : 10, high: 10 + range, low: 10, volume });

describe('classifyVolume', () => {
  it('flags a bar at the high-volume threshold of its average, by the direction of the candle', () => {
    const result = classifyVolume([bar(100), bar(100), bar(100), bar(500, 20, false)], settings);
    expect(result.at(-1)).toMatchObject({ kind: 'high', up: false });
    expect(result.at(-1)!.relative).toBeCloseTo(500 / 200);
  });

  it('flags a bar far under its average as low volume', () => {
    expect(classifyVolume([bar(100), bar(100), bar(100), bar(20)], settings).at(-1)?.kind).toBe('low');
  });

  it('flags as churn the bar spending more volume per unit of range than any other of a full lookback', () => {
    const result = classifyVolume([bar(100, 4), bar(100, 4), bar(100, 4), bar(150, 1)], settings);
    expect(result.map((b) => b.kind)).toEqual(['normal', 'normal', 'normal', 'churn']);
  });

  it('lets high volume win over churn, and needs the absolute floor too', () => {
    const narrowAndHeavy = [bar(100), bar(100), bar(100), bar(600, 0.5)];
    expect(classifyVolume(narrowAndHeavy, settings).at(-1)?.kind).toBe('high');
    expect(classifyVolume(narrowAndHeavy, { ...settings, minVolume: 1000 }).at(-1)?.kind).toBe('churn');
  });
});
