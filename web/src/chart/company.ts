import type { Company } from '../../../shared/schemas.ts';
import { dateFormat } from '../format.ts';
import { t } from '../../../shared/i18n.ts';
import { daysUntil } from '../../../shared/time.ts';

// A report this close is said in the bar, in the ticket and in amber on the last days.
export const EARNINGS_SHOWN_WITHIN_DAYS = 14;
export const EARNINGS_WARN_WITHIN_DAYS = 3;
const DAY_TEXT = dateFormat({ day: 'numeric', month: 'short' });

// The next earnings report from today, with how it is said: « aujourd’hui », « demain », « dans 5 jours », « le 18 févr. ».
export function nextEarnings(company: Company | null, today: string): { date: string; days: number; text: string } | null {
  const date = company?.earnings.find((r) => r.date >= today)?.date;
  if (!date) return null;
  const days = daysUntil(date, today);
  const text = days === 0 ? t('aujourd’hui') : days === 1 ? t('demain') : days <= EARNINGS_SHOWN_WITHIN_DAYS ? t('dans {count} jours', { count: days }) : t('le {date}', { date: DAY_TEXT.format(Date.parse(date)) });
  return { date, days, text };
}
