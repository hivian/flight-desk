import { PERIODS, type Period, type Preset } from './schemas.ts';

// An interval's count and unit: 45m is 45 minutes, 6h, 3D, 2W, 4M, 1Y.
export type PeriodUnit = 'm' | 'h' | 'D' | 'W' | 'M' | 'Y';
export const partsOf = (period: Period) => ({ count: Number.parseInt(period, 10), unit: period.at(-1) as PeriodUnit });

const UNIT_MINUTES: Record<PeriodUnit, number> = { m: 1, h: 60, D: 1440, W: 7 * 1440, M: 30 * 1440, Y: 365 * 1440 };
// What an interval spans on the calendar, a month counted 30 days: to order them, not to date a bar.
export const minutesOf = (period: Period) => {
  const { count, unit } = partsOf(period);
  return count * UNIT_MINUTES[unit];
};
export const byLength = (a: Period, b: Period) => minutesOf(a) - minutesOf(b);
export const isIntraday = (period: Period) => minutesOf(period) < UNIT_MINUTES.D;

export const isPreset = (period: Period): period is Preset => (PERIODS as readonly string[]).includes(period);
// The desk's own interval nearest under one the trader made: what is set interval by interval is read there.
export const presetUnder = (period: Period): Preset => (isPreset(period) ? period : PERIODS.findLast((p) => minutesOf(p) <= minutesOf(period))!);
