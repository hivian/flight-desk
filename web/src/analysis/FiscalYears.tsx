import type { ListingCurrency } from '../../../shared/schemas.ts';
import { DAY_SHORT_MONTH, formatPct, signClass } from '../format.ts';
import { Money } from '../Money.tsx';
import { Block, dash } from './performance-pieces.tsx';
import type { YearReturn } from '../../../shared/performance.ts';
import { t } from '../../../shared/text.ts';

const yearCell = 'px-2 py-2 text-right tabular-nums';

// Each fiscal year of the account (the calendar year in France), from the Flex history: what it made, and three ways
// to read it as a return, which part only when deposits or withdrawals came during the year.
export function FiscalYears({ years, currency }: { years: YearReturn[]; currency: ListingCurrency }) {
  const money = (v: number, signed = false) => <Money value={v} currency={currency} signed={signed} />;
  const rate = (v: number | null) => (v === null ? <span className="text-muted">{dash}</span> : <span className={signClass(v)}>{formatPct(v * 100, 2, true)}</span>);
  const thisYear = new Date().getFullYear();
  // The opening year says when the first money came; the current one runs to the last close.
  const span = (y: YearReturn) =>
    y.start === 0 ? t('opened on {day}', { day: DAY_SHORT_MONTH.format(Date.parse(y.from)) }) : y.year === thisYear ? t('to {day}', { day: DAY_SHORT_MONTH.format(Date.parse(y.to)) }) : null;
  return (
    <Block id="fiscal-years" title="Year by year" lead="From IBKR’s Flex history.">
      <div className="overflow-x-auto">
        <table className="w-full border-collapse whitespace-nowrap">
          <thead className="text-2xs text-muted">
            <tr className="border-b border-rule">
              <th className="py-2 pr-2 text-left font-normal">Year</th>
                          <th className={`${yearCell} font-normal`}>Start</th>
                          <th className={`${yearCell} font-normal`}>Deposits</th>
                          <th className={`${yearCell} font-normal`}>Withdrawals</th>
                          <th className={`${yearCell} font-normal`}>End</th>
                          <th className={`${yearCell} font-normal`}>Gain</th>
                          <th className={`${yearCell} font-normal`}>Non-trading</th>
                          <th className={`${yearCell} font-normal`}>Gain %</th>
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
        <dt className="font-bold text-ink">Non-trading</dt>
        <dd className="text-ink-2">What the account earned or paid without a trade: interest on the margin loan, dividends, IBKR fees. Included in the gain.</dd>
        <dt className="font-bold text-ink">Gain %</dt>
        <dd className="text-ink-2">The gain as a share of what you put in: the starting value, plus deposits, minus withdrawals.</dd>
        <dt className="font-bold text-ink">TWR</dt>
        <dd className="text-ink-2">Daily returns chained together, without the effect of deposits: how your trading did.</dd>
        <dt className="font-bold text-ink">IRR</dt>
        <dd className="text-ink-2">Counts when you deposited and withdrew: how your money did. Over the year, not annualised.</dd>
      </dl>
    </Block>
  );
}

