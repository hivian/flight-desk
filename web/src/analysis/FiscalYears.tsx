import type { ListingCurrency } from '../../../shared/schemas.ts';
import { DAY_SHORT_MONTH, formatPct, signClass } from '../format.ts';
import { Money } from '../Money.tsx';
import { Block, dash } from './performance-pieces.tsx';
import type { YearReturn } from '../../../shared/performance.ts';
import { t } from '../../../shared/i18n.ts';

const yearCell = 'px-2 py-2 text-right tabular-nums';

// Each fiscal year of the account (the calendar year in France), from the Flex history: what it made, and three ways
// to read it as a return, which part only when deposits or withdrawals came during the year.
export function FiscalYears({ years, currency }: { years: YearReturn[]; currency: ListingCurrency }) {
  const money = (v: number, signed = false) => <Money value={v} currency={currency} signed={signed} />;
  const rate = (v: number | null) => (v === null ? <span className="text-muted">{dash}</span> : <span className={signClass(v)}>{formatPct(v * 100, 2, true)}</span>);
  const thisYear = new Date().getFullYear();
  // The opening year says when the first money came; the current one runs to the last close.
  const span = (y: YearReturn) =>
    y.start === 0 ? t('ouvert le {day}', { day: DAY_SHORT_MONTH.format(Date.parse(y.from)) }) : y.year === thisYear ? t('au {day}', { day: DAY_SHORT_MONTH.format(Date.parse(y.to)) }) : null;
  return (
    <Block id="fiscal-years" title={t('Année par année')} lead={t('Chaque année fiscale, du 1er janvier au 31 décembre, d’après l’historique Flex d’IBKR.')}>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse whitespace-nowrap">
          <thead className="text-2xs text-muted">
            <tr className="border-b border-rule">
              <th className="py-2 pr-2 text-left font-normal">{t('Année')}</th>
                          <th className={`${yearCell} font-normal`}>{t('Début')}</th>
                          <th className={`${yearCell} font-normal`}>{t('Dépôts')}</th>
                          <th className={`${yearCell} font-normal`}>{t('Retraits')}</th>
                          <th className={`${yearCell} font-normal`}>{t('Fin')}</th>
                          <th className={`${yearCell} font-normal`}>{t('Gain')}</th>
                          <th className={`${yearCell} font-normal`}>{t('Hors trading')}</th>
                          <th className={`${yearCell} font-normal`}>{t('Brute')}</th>
              <th className={`${yearCell} font-normal`}>TWR</th>
              <th className={`${yearCell} pr-0 font-normal`}>IRR</th>
            </tr>
          </thead>
          <tbody>
            {years.map((y) => (
              <tr key={y.year} className="border-b border-rule">
                <th scope="row" className="py-2 pr-2 text-left font-bold text-ink">
                  {y.year}
                  {span(y) && <span className="ml-2 text-2xs font-normal text-muted">{span(y)}</span>}
                </th>
                <td className={yearCell}>{money(y.start)}</td>
                <td className={yearCell}>{y.deposits === 0 ? <span className="text-muted">{dash}</span> : money(y.deposits, true)}</td>
                <td className={yearCell}>{y.withdrawals === 0 ? <span className="text-muted">{dash}</span> : money(y.withdrawals, true)}</td>
                <td className={yearCell}>{money(y.end)}</td>
                <td className={`${yearCell} ${signClass(y.gain)}`}>{money(y.gain, true)}</td>
                <td className={yearCell}>{y.other === 0 ? <span className="text-muted">{dash}</span> : <span className={signClass(y.other)}>{money(y.other, true)}</span>}</td>
                <td className={yearCell}>{rate(y.simple)}</td>
                <td className={yearCell}>{rate(y.twr)}</td>
                <td className={`${yearCell} pr-0`}>{rate(y.irr)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-2xs">
        <dt className="font-bold text-ink">{t('Hors trading')}</dt>
        <dd className="text-ink-2">{t('Ce que le compte a gagné ou payé sans trade : intérêts de l’emprunt sur marge, dividendes, frais IBKR. Compris dans le gain.')}</dd>
        <dt className="font-bold text-ink">{t('Brute')}</dt>
        <dd className="text-ink-2">{t('Le gain, dépôts et retraits retirés, sur le capital engagé : valeur de début, plus les dépôts, moins les retraits.')}</dd>
        <dt className="font-bold text-ink">TWR</dt>
        <dd className="text-ink-2">{t('Les rendements de chaque jour enchaînés, sans effet des dépôts : ce que le trading a fait d’un euro.')}</dd>
        <dt className="font-bold text-ink">IRR</dt>
        <dd className="text-ink-2">{t('Chaque euro pesé par son temps dans le compte, sur la période de l’année, non annualisé.')}</dd>
      </dl>
    </Block>
  );
}

