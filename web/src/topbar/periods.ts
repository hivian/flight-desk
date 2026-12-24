import { Period, PERIODS } from '../../../shared/schemas.ts';
import { byLength, isIntraday, partsOf, type PeriodUnit } from '../../../shared/periods.ts';
import { t } from '../../../shared/text.ts';

type Words = { short: string; one: string; many: string };
const UNITS: Record<PeriodUnit, Words> = {
  m: { short: '{count}m', one: '1 minute', many: '{count} minutes' },
  h: { short: '{count}h', one: '1 hour', many: '{count} hours' },
  D: { short: '{count}D', one: '1 day', many: '{count} days' },
  W: { short: '{count}W', one: '1 week', many: '{count} weeks' },
  M: { short: '{count}M', one: '1 month', many: '{count} months' },
  Y: { short: '{count}Y', one: '1 year', many: '{count} years' },
};
const say = (period: Period, form: (words: Words, count: number) => string) => {
  const { count, unit } = partsOf(period);
  return t(form(UNITS[unit], count), { count });
};
export const periodShort = (period: Period) => say(period, ({ short }) => short);
export const periodTitle = (period: Period) => say(period, ({ one, many }, count) => (count === 1 ? one : many));

const FAMILIES: { label: string; holds: (period: Period) => boolean }[] = [
  { label: 'Minutes', holds: (period) => partsOf(period).unit === 'm' },
  { label: 'Hours', holds: (period) => partsOf(period).unit === 'h' },
  { label: 'Days and longer', holds: (period) => !isIntraday(period) },
];
// The menu's units: the desk's, and the trader's own among them.
export const periodFamilies = (own: readonly Period[]) => {
  const all = [...new Set([...PERIODS, ...own])].sort(byLength);
  return FAMILIES.map(({ label, holds }) => ({ label, periods: all.filter(holds) }));
};

// What a trader types on the chart to change the unit, TradingView style: minutes as a number, or a count and a letter
// or a word, a day, a week, a month or a year without its 1.
const TYPED = /^(\d{0,4})(m|min|h|d|j|w|s|mo|mois|y|a|an)?$/;
const LETTERS: Record<string, PeriodUnit> = { m: 'm', min: 'm', h: 'h', d: 'D', j: 'D', w: 'W', s: 'W', mo: 'M', mois: 'M', y: 'Y', a: 'Y', an: 'Y' };
// The examples the prompt shows.
export const typedExamples = () => '5, 45, 240 or 1h, 6h, D, 3D, W, 1M, 1Y';

export function parsePeriod(typed: string): Period | null {
  const raw = typed.trim().replace(/\s+/g, '');
  // An upper-case M after a number means months, as on TradingView: 1M, 3M, 6M, 12M.
  const match = TYPED.exec(/^\d+M$/.test(raw) ? raw.replace('M', 'mo') : raw.toLowerCase());
  if (!match) return null;
  const [, digits = '', word = 'm'] = match;
  const unit = LETTERS[word]!;
  if (digits === '' && isIntraday(`1${unit}` as Period)) return null;
  const count = digits === '' ? 1 : Number(digits);
  // Whole hours said in minutes, a year said in months: the interval the desk already has under its own name.
  const named = unit === 'm' && count % 60 === 0 ? `${count / 60}h` : unit === 'M' && count === 12 ? '1Y' : `${count}${unit}`;
  return Period.safeParse(named).data ?? null;
}
