import type { Company, CompanyEarnings } from './schemas.ts';
import { daysUntil } from './time.ts';

// The post-earnings drift: after a report beating or missing its estimate, a stock tends to go on drifting the same way
// for some sixty sessions. Measured on the S&P 500 from 2017 to 2026 (research/, 5 Dec. 2026): small, but there every
// year, the only ingredient that was. Sixty sessions, in calendar days.
export const DRIFT_DAYS = 90;

// The EPS published against the estimate, in percent of the estimate; null without both or with an estimate of zero.
export const surprisePct = ({ epsActual, epsEstimate }: CompanyEarnings): number | null =>
  epsActual === null || epsEstimate === null || epsEstimate === 0 ? null : ((epsActual - epsEstimate) / Math.abs(epsEstimate)) * 100;

export type EarningsSurprise = { date: string; actual: number; estimate: number; pct: number; daysSince: number };

// The last report published, while its drift may still run: its EPS against the estimate and the days since.
export function earningsSurprise(company: Company | null, today: string): EarningsSurprise | null {
  const last = company?.earnings.filter((r) => r.date <= today && r.epsActual !== null).at(-1);
  const pct = last ? surprisePct(last) : null;
  if (!last || pct === null) return null;
  const daysSince = daysUntil(today, last.date);
  return daysSince > DRIFT_DAYS ? null : { date: last.date, actual: last.epsActual!, estimate: last.epsEstimate!, pct, daysSince };
}
