import { useState, type CSSProperties } from 'react';
import type { ListingCurrency } from '../../../shared/schemas.ts';
import { formatR, dateFormat, SIDE_TAG, signClass, DATE_TIME } from '../format.ts';
import { Money } from '../Money.tsx';
import { useTrades } from '../trades/use-trades.ts';
import { monthCalendar, monthOf, deskDay, shiftMonth, TRADING_DAYS, type CalendarDay, type Month, type Total } from './calendar.ts';
import { LoadState } from '../ui.tsx';
import { Block } from './performance-pieces.tsx';
import { msg, t } from '../../../shared/i18n.ts';

const MONTH_TITLE = dateFormat({ timeZone: 'UTC', month: 'long', year: 'numeric' });
const DAY_TITLE = dateFormat({ timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' });
const WEEKDAYS = [msg('Lun'), msg('Mar'), msg('Mer'), msg('Jeu'), msg('Ven')].slice(0, TRADING_DAYS);
// A column per trading day, then the week's total, which a phone puts under its days.
const columns = {
  className: 'grid gap-1.5 [grid-template-columns:var(--days)_minmax(0,0.9fr)] max-desk:gap-1 max-desk:[grid-template-columns:var(--days)]',
  style: { '--days': `repeat(${TRADING_DAYS}, minmax(0, 1fr))` } as CSSProperties,
};
const nav = 'touch grid size-7 place-items-center rounded-control border border-rule text-ink-2 hover:border-set hover:text-ink';

const wash = (pnl: number) => (pnl > 0 ? 'bg-good/10' : pnl < 0 ? 'bg-critical/10' : 'bg-raised');

function Figures({ total, currency, strong, wraps }: { total: Total; currency: ListingCurrency; strong?: boolean; wraps?: boolean }) {
  return (
    <>
      <span className={`tabular-nums ${strong ? 'font-bold' : ''} ${signClass(total.pnl)}`}>
        <Money value={total.pnl} currency={currency} signed wraps={wraps} />
      </span>
      <span className="text-2xs text-ink-2 tabular-nums">
        {total.r === null ? '' : `${formatR(total.r, true)}, `}
        <span className="whitespace-nowrap">{t('{count} trade', { count: total.trades.length })}</span>
      </span>
    </>
  );
}

type DayProps = { day: CalendarDay; today: boolean; future: boolean; selected: boolean; currency: ListingCurrency; onSelect: () => void };

function DayCell({ day, today, future, selected, currency, onSelect }: DayProps) {
  const { total } = day;
  const frame = selected ? 'border-set' : today ? 'border-ink-2' : 'border-rule';
  const body = (
    <>
      <span className="flex items-center justify-between text-2xs text-muted">
        {day.day}
        {day.bestOfWeek && (
          <span className="text-warning" title={t('Meilleur jour de la semaine')}>
            ★
          </span>
        )}
      </span>
      {total && <Figures total={total} currency={currency} strong wraps />}
    </>
  );
  const box = `grid min-h-14 content-start gap-0.5 rounded-control border px-2 py-1.5 text-left max-desk:px-1 max-desk:text-2xs ${frame}`;
  if (!day.inMonth) return <div className={`${box} border-transparent opacity-40`}>{body}</div>;
  if (!total) return <div className={`${box} ${future ? 'opacity-50' : ''}`}>{body}</div>;
  return (
    <button type="button" aria-pressed={selected} onClick={onSelect} className={`${box} ${wash(total.pnl)} hover:border-set`}>
      {body}
    </button>
  );
}

// The P&L of each trading day, a block of the performance page: closed trades by the desk's day they closed, the
// week's total at the end of each row, the month's by its name.
export function CalendarBlock({ baseCurrency }: { baseCurrency: ListingCurrency }) {
  const { trades, error } = useTrades();
  const [month, setMonth] = useState<Month>(() => monthOf(Date.now()));
  const [selected, setSelected] = useState<string | null>(null);
  const calendar = trades ? monthCalendar(trades, month) : null;
  const today = deskDay(Date.now());
  const chosen = calendar?.weeks.flatMap((w) => w.days).find((d) => d.date === selected && d.total);
  const go = (by: number) => {
    setMonth(shiftMonth(month, by));
    setSelected(null);
  };

  return (
    <Block
      id="calendar"
      title={t('Calendrier')}
      lead={t('Ton résultat net de chaque jour de bourse, par jour de clôture des trades. Clique sur un jour pour voir ses trades.')}
      controls={
        <div className="flex flex-wrap items-center gap-4">
          <p className="flex items-baseline gap-3">
            {calendar?.total ? <Figures total={calendar.total} currency={baseCurrency} strong /> : <span className="text-2xs text-ink-2">{t('Aucun trade clôturé ce mois-ci.')}</span>}
          </p>
          <div className="flex items-center gap-2">
            <button type="button" aria-label={t('Mois précédent')} onClick={() => go(-1)} className={nav}>
              ‹
            </button>
            <h3 className="w-36 text-center font-bold text-ink first-letter:uppercase">{MONTH_TITLE.format(Date.UTC(month.year, month.month))}</h3>
            <button type="button" aria-label={t('Mois suivant')} onClick={() => go(1)} className={nav}>
              ›
            </button>
          </div>
        </div>
      }
    >
      {!calendar ? (
        <LoadState error={error} waiting={t('Chargement des trades…')} />
      ) : (
        <div className="grid gap-1.5" aria-label={t('Calendrier du mois')}>
          <div className={`${columns.className} text-2xs text-muted`} style={columns.style}>
            {WEEKDAYS.map((label) => (
              <span key={label} className="px-2">
                {t(label)}
              </span>
            ))}
            <span className="px-2 max-desk:hidden">{t('Semaine')}</span>
          </div>
          {calendar.weeks.map((week) => (
            <div key={week.days[0]!.date} {...columns}>
              {week.days.map((day) => (
                <DayCell
                  key={day.date}
                  day={day}
                  today={day.date === today}
                  future={day.date > today}
                  selected={day.date === selected}
                  currency={baseCurrency}
                  onSelect={() => setSelected(day.date === selected ? null : day.date)}
                />
              ))}
              <div className="grid min-h-14 content-center gap-0.5 rounded-control bg-panel px-2 py-1.5 max-desk:col-span-full max-desk:flex max-desk:min-h-0 max-desk:items-baseline max-desk:gap-3">
                <span className="text-2xs text-muted desk:hidden">{t('Semaine')}</span>
                {week.total ? <Figures total={week.total} currency={baseCurrency} /> : <span className="text-2xs text-muted">—</span>}
              </div>
            </div>
          ))}
        </div>
      )}

        {chosen?.total && (
          <section className="grid gap-2">
            <h3 className="font-bold text-ink first-letter:uppercase">{DAY_TITLE.format(Date.parse(chosen.date))}</h3>
            <ul className="grid divide-y divide-rule border-y border-rule">
              {chosen.total.trades.map((trade) => (
                <li key={trade.id} className="grid grid-cols-[auto_auto_minmax(0,1fr)_auto_auto] items-baseline gap-3 py-2 tabular-nums">
                  <span className="font-bold text-ink">{trade.symbol}</span>
                  <span className="text-2xs text-ink-2">{SIDE_TAG[trade.side]}</span>
                  <span className="text-2xs text-muted">{DATE_TIME.format(trade.closedAt!)}</span>
                  <span className={`text-right ${signClass(trade.pnl!)}`}>
                    <Money value={trade.pnl!} currency={baseCurrency} signed />
                  </span>
                  <span className="text-right text-ink-2">{trade.r === null ? '—' : formatR(trade.r, true)}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
    </Block>
  );
}
