import { describe, expect, it } from 'vitest';
import { classifyVolume, VOLUME_PALETTE, VOLUME_SLOTS, volumeSlot, type VolumeBar } from './volume-classes.ts';

const settings = { maLength: 3, lookback: 3, minVolume: 0, highRelative: 1.5, lowRelative: 0.5 };
// A bar of the range and volume given, rising unless told otherwise.
const bar = (volume: number | undefined, range = 10, up = true) => ({ open: 100, close: up ? 100 + range / 2 : 100 - range / 2, high: 100 + range, low: 100 - range, volume });
const kinds = (bars: VolumeBar[]) => bars.map((b) => b.kind);

describe('classifyVolume', () => {
  it('classifies nothing without bars, and reads a bar without a volume as none at all', () => {
    expect(classifyVolume([], settings)).toEqual([]);
    const [first] = classifyVolume([bar(undefined)], settings);
    expect(first).toEqual({ volume: 0, kind: 'low', up: true, relative: 0 });
  });

  it('reads the first bar as usual against itself, a volume well over its average as high, well under as low', () => {
    const bars = classifyVolume([bar(100), bar(100), bar(300), bar(20)], settings);
    expect(bars[0]).toMatchObject({ kind: 'normal', relative: 1 });
    // 300 against the mean of 100, 100 and 300: 1.8 times.
    expect(bars[2]).toMatchObject({ kind: 'high' });
    expect(bars[2]!.relative).toBeCloseTo(1.8);
    // 20 against the mean of 100, 300 and 20.
    expect(bars[3]).toMatchObject({ kind: 'low' });
    expect(bars[3]!.relative).toBeCloseTo(20 / 140);
  });

  it('averages over the last bars only, the window sliding', () => {
    const bars = classifyVolume([bar(100), bar(100), bar(100), bar(400)], { ...settings, maLength: 2 });
    expect(bars[3]!.relative).toBeCloseTo(400 / 250);
    expect(kinds(bars)).toEqual(['normal', 'normal', 'normal', 'high']);
  });

  it('asks a high-volume bar to reach the floor too, else it reads as usual', () => {
    expect(kinds(classifyVolume([bar(100), bar(100), bar(300)], { ...settings, minVolume: 300 }))).toEqual(['normal', 'normal', 'high']);
    // Under the floor, the bar reads by its effort: the same range for three times the volume is churn, a wider one is usual.
    expect(kinds(classifyVolume([bar(100), bar(100), bar(300)], { ...settings, minVolume: 301 }))).toEqual(['normal', 'normal', 'churn']);
    expect(kinds(classifyVolume([bar(100), bar(100), bar(300, 30)], { ...settings, minVolume: 301 }))).toEqual(['normal', 'normal', 'normal']);
  });

  it('calls churn a bar whose volume per unit of range beats every bar of a full lookback window', () => {
    // The same volume on a tenth of the range: ten times the effort, once the window is full.
    expect(kinds(classifyVolume([bar(100), bar(100), bar(100), bar(100, 1)], settings))).toEqual(['normal', 'normal', 'normal', 'churn']);
    expect(kinds(classifyVolume([bar(100), bar(100, 1)], settings))).toEqual(['normal', 'normal']);
    // A churn bar still in the window stops the next one of the same effort.
    expect(kinds(classifyVolume([bar(100), bar(100), bar(100, 1), bar(100, 1)], settings))).toEqual(['normal', 'normal', 'churn', 'normal']);
    // Beaten by an earlier bar in the window: no churn.
    expect(kinds(classifyVolume([bar(100, 1), bar(100), bar(100, 2)], settings))).toEqual(['normal', 'normal', 'normal']);
    // Equal effort does not beat.
    expect(kinds(classifyVolume([bar(100), bar(100), bar(100)], settings))).toEqual(['normal', 'normal', 'normal']);
  });

  it('spends a rangeless bar’s whole volume for nothing: churn, unless it traded nothing', () => {
    expect(kinds(classifyVolume([bar(100), bar(100), bar(100, 0)], settings))).toEqual(['normal', 'normal', 'churn']);
    expect(kinds(classifyVolume([bar(100), bar(100), bar(0, 0)], settings))).toEqual(['normal', 'normal', 'low']);
    // Two rangeless bars in the window: the second does not beat the first.
    expect(kinds(classifyVolume([bar(100), bar(100, 0), bar(100, 0)], settings))).toEqual(['normal', 'normal', 'normal']);
  });

  it('puts high and low volume before churn, whatever the effort', () => {
    expect(kinds(classifyVolume([bar(100), bar(100), bar(300, 1)], settings))).toEqual(['normal', 'normal', 'high']);
    expect(kinds(classifyVolume([bar(100), bar(100), bar(20, 0.01)], settings))).toEqual(['normal', 'normal', 'low']);
  });

  it('tells a rising bar from a falling one by its close against its open, a flat bar rising', () => {
    const bars = classifyVolume([bar(100), bar(100, 10, false), { open: 100, close: 100, high: 101, low: 99, volume: 100 }], settings);
    expect(bars.map((b) => b.up)).toEqual([true, false, true]);
  });
});

describe('volumeSlot', () => {
  it('maps each kind and direction to its colour slot, low volume to one slot either way', () => {
    const slot = (kind: VolumeBar['kind'], up: boolean) => volumeSlot({ volume: 1, relative: 1, kind, up });
    expect([slot('high', true), slot('high', false)]).toEqual([0, 1]);
    expect([slot('low', true), slot('low', false)]).toEqual([2, 2]);
    expect([slot('churn', true), slot('churn', false)]).toEqual([3, 4]);
    expect([slot('normal', true), slot('normal', false)]).toEqual([5, 6]);
    expect(VOLUME_PALETTE).toHaveLength(VOLUME_SLOTS.length);
  });
});
