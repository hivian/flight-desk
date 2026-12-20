import { PERIODS, type Period } from '../../../shared/schemas.ts';
import { msg, t, translated } from '../../../shared/i18n.ts';

export const PERIOD_SHORT: Record<Period, string> = translated({
  '1m': '1m',
  '2m': '2m',
  '3m': '3m',
  '5m': '5m',
  '10m': '10m',
  '15m': '15m',
  '30m': '30m',
  '1h': '1h',
  '2h': '2h',
  '3h': '3h',
  '4h': '4h',
  '1D': msg('1J'),
  '1W': msg('1S'),
  '2W': msg('2S'),
  '1M': '1M',
  '3M': '3M',
  '6M': '6M',
  '1Y': msg('1A'),
});

export const PERIOD_TITLE: Record<Period, string> = translated({
  '1m': msg('1 minute'),
  '2m': msg('2 minutes'),
  '3m': msg('3 minutes'),
  '5m': msg('5 minutes'),
  '10m': msg('10 minutes'),
  '15m': msg('15 minutes'),
  '30m': msg('30 minutes'),
  '1h': msg('1 heure'),
  '2h': msg('2 heures'),
  '3h': msg('3 heures'),
  '4h': msg('4 heures'),
  '1D': msg('1 jour'),
  '1W': msg('1 semaine'),
  '2W': msg('2 semaines'),
  '1M': msg('1 mois'),
  '3M': msg('3 mois'),
  '6M': msg('6 mois'),
  '1Y': msg('1 an'),
});

export const PERIOD_FAMILIES: { label: string; periods: Period[] }[] = translated([
  { label: msg('Minutes'), periods: ['1m', '2m', '3m', '5m', '10m', '15m', '30m'] },
  { label: msg('Heures'), periods: ['1h', '2h', '3h', '4h'] },
  { label: msg('Jours et plus'), periods: ['1D', '1W', '2W', '1M', '3M', '6M', '1Y'] },
]);


// What a trader types on the chart to change the unit, TradingView style: minutes as a number, hours, or a day, a week,
// a month in a letter or a word, a 1 before it or not.
const TYPED_MINUTES: Record<string, Period> = { '60': '1h', '120': '2h', '180': '3h', '240': '4h' };
const TYPED_UNITS: [RegExp, Period][] = [
  [/^1?(d|j)$/, '1D'],
  [/^1?(w|s)$/, '1W'],
  [/^1?(mo|mois)$/, '1M'],
  [/^(1?(y|a|an)|12m)$/, '1Y'],
];
// The examples the prompt shows.
export const typedExamples = () => t('1, 5, 15, 60, 240 ou 1h, 4h, J, S, 1M, 3M, 6M, 1A');

export function parsePeriod(typed: string): Period | null {
  const raw = typed.trim().replace(/\s+/g, '');
  // An upper-case M after a number means months, as on TradingView: 1M, 3M, 6M, 12M.
  const months = /^(1|3|6|12)M$/.exec(raw);
  if (months) return months[1] === '12' ? '1Y' : (`${months[1]}M` as Period);
  const text = raw.toLowerCase();
  if (TYPED_MINUTES[text]) return TYPED_MINUTES[text];
  const unit = TYPED_UNITS.find(([pattern]) => pattern.test(text));
  if (unit) return unit[1];
  // Minutes also as 5min.
  const isMonths = (p: Period) => p.endsWith('M');
  const minutes = (p: Period) => (p.endsWith('m') && !isMonths(p) ? [`${p.toLowerCase()}in`] : []);
  return (
    PERIODS.find((p) => [p.toLowerCase(), ...minutes(p), PERIOD_SHORT[p].toLowerCase()].includes(text) && !isMonths(p)) ??
    PERIODS.find((p) => p === `${text}m`) ??
    null
  );
}
