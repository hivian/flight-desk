import { Period, PERIODS } from '../../../shared/schemas.ts';
import { byLength, isIntraday, partsOf, type PeriodUnit } from '../../../shared/periods.ts';
import { msg, t, translated } from '../../../shared/i18n.ts';

type Words = { short: string; one: string; many: string };
const UNITS: Record<PeriodUnit, Words> = {
  m: { short: msg('{count}m'), one: msg('1 minute'), many: msg('{count} minutes') },
  h: { short: msg('{count}h'), one: msg('1 heure'), many: msg('{count} heures') },
  D: { short: msg('{count}J'), one: msg('1 jour'), many: msg('{count} jours') },
  W: { short: msg('{count}S'), one: msg('1 semaine'), many: msg('{count} semaines') },
  M: { short: msg('{count}M'), one: msg('1 mois'), many: msg('{count} mois') },
  Y: { short: msg('{count}A'), one: msg('1 an'), many: msg('{count} ans') },
};
const say = (period: Period, form: (words: Words, count: number) => string) => {
  const { count, unit } = partsOf(period);
  return t(form(UNITS[unit], count), { count });
};
export const periodShort = (period: Period) => say(period, ({ short }) => short);
export const periodTitle = (period: Period) => say(period, ({ one, many }, count) => (count === 1 ? one : many));

const FAMILIES: { label: string; holds: (period: Period) => boolean }[] = translated([
  { label: msg('Minutes'), holds: (period) => partsOf(period).unit === 'm' },
  { label: msg('Heures'), holds: (period) => partsOf(period).unit === 'h' },
  { label: msg('Jours et plus'), holds: (period) => !isIntraday(period) },
]);
// The menu's units: the desk's, and the trader's own among them.
export const periodFamilies = (own: readonly Period[]) => {
  const all = [...new Set([...PERIODS, ...own])].sort(byLength);
  return FAMILIES.map(({ label, holds }) => ({ label, periods: all.filter(holds) }));
};

// The units a trader's own interval is counted in, and the most of each.
export const OWN_UNITS: { unit: 'm' | 'h' | 'D' | 'W' | 'M'; label: string }[] = translated([
  { unit: 'm', label: msg('minutes') },
  { unit: 'h', label: msg('heures') },
  { unit: 'D', label: msg('jours') },
  { unit: 'W', label: msg('semaines') },
  { unit: 'M', label: msg('mois') },
]);

// What a trader types on the chart to change the unit, TradingView style: minutes as a number, or a count and a letter
// or a word, a day, a week, a month or a year without its 1.
const TYPED = /^(\d{0,4})(m|min|h|d|j|w|s|mo|mois|y|a|an)?$/;
const LETTERS: Record<string, PeriodUnit> = { m: 'm', min: 'm', h: 'h', d: 'D', j: 'D', w: 'W', s: 'W', mo: 'M', mois: 'M', y: 'Y', a: 'Y', an: 'Y' };
// The examples the prompt shows.
export const typedExamples = () => t('5, 45, 240 ou 1h, 6h, J, 3J, S, 1M, 1A');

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
