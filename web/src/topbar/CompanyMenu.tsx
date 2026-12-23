import { useId } from 'react';
import { dateFormat } from '../format.ts';
import { formatPct, formatQuote } from '../../../shared/format.ts';
import type { Company } from '../../../shared/schemas.ts';
import { earningsSurprise, surprisePct } from '../../../shared/earnings.ts';
import { EARNINGS_WARN_WITHIN_DAYS, nextEarnings } from '../chart/company.ts';
import { usePhone } from '../shell/use-phone.ts';
import { Menu } from '../ui.tsx';
import { t } from '../../../shared/i18n.ts';

const DAY_LONG = dateFormat({ weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
// The report's day in a phone's bar, short whatever the days left.
const DAY_MONTH = dateFormat({ day: 'numeric', month: 'short' });
const DAY_SHORT = dateFormat({ day: 'numeric', month: 'short', year: 'numeric' });
// The last reports shown under the next one: what the company does against what was expected of it.
const PAST_SHOWN = 4;

const tone = (pct: number) => (pct >= 0 ? 'text-good-ink' : 'text-critical-ink');

// The next earnings report, said in the bar and opened on its details: the date, the days left, the EPS expected, the
// last reports against their estimates, the next ex-dividend, and the company's profile. After a report, its surprise
// beside it while the drift may run; under it on a phone.
export function CompanyMenu({ company, today }: { company: Company; today: string }) {
  const id = useId();
  const phone = usePhone();
  const report = nextEarnings(company, today);
  const surprise = earningsSurprise(company, today);
  if (!report && !surprise) return null;
  const expected = report ? (company.earnings.find((r) => r.date === report.date)?.epsEstimate ?? null) : null;
  const past = company.earnings.filter((r) => r.date < today && r.epsActual !== null).slice(-PAST_SHOWN).toReversed();
  const dividend = company.dividends.find((d) => d.exDate >= today) ?? company.dividends.at(-1) ?? null;
  const profile = [company.sector, company.industry, company.country].filter(Boolean).join(' · ');
  return (
    <Menu
      id={id}
      label={report ? t('Résultats {when} : le détail', { when: report.text }) : t('Derniers résultats : le détail')}
      button={
        <span className="flex items-center gap-2 text-2xs whitespace-nowrap max-desk:flex-col max-desk:items-start max-desk:gap-0 max-desk:text-[12px] max-desk:leading-4">
          {report && <span className={report.days <= EARNINGS_WARN_WITHIN_DAYS ? 'text-warning' : 'text-muted'}>{phone ? t('Rés. {date}', { date: DAY_MONTH.format(Date.parse(report.date)) }) : t('Résultats {when}', { when: report.text })}</span>}
          {surprise && <span className={tone(surprise.pct)}>{t('BPA {pct}', { pct: formatPct(surprise.pct, 1, true) })}</span>}
        </span>
      }
    >
      <div className="grid w-80 gap-3 p-2 text-2xs">
        <div>
          <p className="font-bold text-ink">{company.name}</p>
          {profile && <p className="text-muted">{profile}</p>}
        </div>
        {surprise && (
          <div>
            <p className="text-muted">{t('Dernier rapport, le {date}', { date: DAY_SHORT.format(Date.parse(surprise.date)) })}</p>
            <p className="text-ink">
              {t('BPA {actual} contre {estimate} attendu', { actual: formatQuote(surprise.actual), estimate: formatQuote(surprise.estimate) })}{' '}
              <span className={tone(surprise.pct)}>({formatPct(surprise.pct, 1, true)})</span>
            </p>
            <p className="text-ink-2">
              {surprise.pct >= 0
                ? t('Après une bonne surprise, le cours tend à poursuivre à la hausse une soixantaine de séances : un vent arrière faible mais régulier pour un achat, contraire pour une vente à découvert.')
                : t('Après une déception, le cours tend à poursuivre à la baisse une soixantaine de séances : un vent contraire faible mais régulier pour un achat, porteur pour une vente à découvert.')}
            </p>
          </div>
        )}
        {report && (
          <div>
            <p className="text-muted">{t('Prochains résultats')}</p>
            <p className="text-ink first-letter:uppercase">
              {DAY_LONG.format(Date.parse(report.date))}, {report.text}
              {expected !== null && <span className="text-ink-2"> · {t('BPA attendu {eps}', { eps: formatQuote(expected) })}</span>}
            </p>
          </div>
        )}
        {past.length > 0 && (
          <div>
            <p className="text-muted">{t('Derniers rapports')}</p>
            <table className="mt-1 w-full tabular-nums">
              <tbody>
                {past.map((r) => {
                  const pct = surprisePct(r);
                  return (
                    <tr key={r.date}>
                      <td className="py-0.5 text-ink-2">{DAY_SHORT.format(Date.parse(r.date))}</td>
                      <td className="py-0.5 text-right text-ink">{formatQuote(r.epsActual!)}</td>
                      <td className="py-0.5 text-right text-muted">{r.epsEstimate === null ? '' : t('attendu {eps}', { eps: formatQuote(r.epsEstimate) })}</td>
                      <td className={`py-0.5 text-right ${pct === null ? 'text-muted' : tone(pct)}`}>{pct === null ? '' : formatPct(pct, 1, true)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {dividend && (
          <div>
            <p className="text-muted">{dividend.exDate >= today ? t('Prochain détachement') : t('Dernier détachement')}</p>
            <p className="text-ink">
              {DAY_SHORT.format(Date.parse(dividend.exDate))} · {t('{amount} par action', { amount: formatQuote(dividend.amount) })}
            </p>
          </div>
        )}
      </div>
    </Menu>
  );
}
