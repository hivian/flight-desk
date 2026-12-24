import { msg } from './i18n.ts';

// Volume bars after Leviathan × Tradingriot, rebuilt from the settings it exposes: each bar's volume against its
// moving average (relative volume) and, for churn, the volume spent per unit of range.
type Ohlcv = { open: number; high: number; low: number; close: number; volume?: number };

export type VolumeKind = 'high' | 'low' | 'churn' | 'normal';
export type VolumeBar = { volume: number; kind: VolumeKind; up: boolean; relative: number };

export type VolumeBarsSettings = {
  maLength: number;
  // Bars over which the volume per unit of range must be the highest for a churn bar.
  lookback: number;
  // Absolute volume a high-volume bar must also reach (0: no floor).
  minVolume: number;
  highRelative: number;
  lowRelative: number;
};

// The chart's own hues, so the bars read with the rest of it: high volume in teal (series-4) when rising and red
// (series-6) when falling, churn in sky blue, low volume in the levels' grey (dimmed), ordinary bars in the market
// greys of the theme. All are theme tokens, set for each theme. In the order of VOLUME_SLOTS.
export const VOLUME_SLOTS = [msg('Fort, hausse'), msg('Fort, baisse'), msg('Faible'), msg('Churn, hausse'), msg('Churn, baisse'), msg('Normal, hausse'), msg('Normal, baisse')] as const;
export const VOLUME_PALETTE = ['series-4', 'series-6', 'level', 'series-3', 'series-3', 'volume-up', 'volume-down'] as const;
const SLOT: Record<VolumeKind, { up: number; down: number }> = { high: { up: 0, down: 1 }, low: { up: 2, down: 2 }, churn: { up: 3, down: 4 }, normal: { up: 5, down: 6 } };
export const volumeSlot = (bar: VolumeBar) => SLOT[bar.kind][bar.up ? 'up' : 'down'];

// High volume first, then low volume, then churn: effort (volume) without result (range).
export function classifyVolume(bars: readonly Ohlcv[], settings: VolumeBarsSettings): VolumeBar[] {
  const volumes = bars.map((bar) => bar.volume ?? 0);
  // A bar without range spends its whole volume for nothing.
  const effort = bars.map((bar, i) => (bar.high > bar.low ? volumes[i]! / (bar.high - bar.low) : volumes[i]! > 0 ? Infinity : 0));
  let sum = 0;
  return bars.map((bar, i) => {
    sum += volumes[i]!;
    if (i >= settings.maLength) sum -= volumes[i - settings.maLength]!;
    const average = sum / Math.min(i + 1, settings.maLength);
    const relative = average > 0 ? volumes[i]! / average : 0;
    // A churn bar beats every other bar of a full lookback window.
    const previous = effort.slice(Math.max(0, i - settings.lookback + 1), i);
    // A window of one bar has nothing to beat: no churn.
    const churn = previous.length > 0 && i >= settings.lookback - 1 && effort[i]! > 0 && effort[i]! > Math.max(...previous);
    const kind: VolumeKind =
      relative >= settings.highRelative && volumes[i]! >= settings.minVolume
        ? 'high'
        : relative <= settings.lowRelative
          ? 'low'
          : churn
            ? 'churn'
            : 'normal';
    return { volume: volumes[i]!, kind, up: bar.close >= bar.open, relative };
  });
}
