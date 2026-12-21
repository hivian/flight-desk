import { useState, type ReactNode } from 'react';
import type { ListingCurrency } from '../../../shared/schemas.ts';
import { DATE_TIME, dateFormat, formatMoney, formatR, signClass } from '../format.ts';
import { Money } from '../Money.tsx';
import type { AccountStats, CurvePoint } from '../../../shared/performance.ts';
import { t } from '../../../shared/i18n.ts';

// The curve, in SVG units; drawn with a non-scaling stroke so that it stretches to the page.
const CURVE = { width: 600, height: 180, pad: 8 };

// A line over the trades or the days, from its first value on, with what lies under the pointer.
function Curve({ values, baseline, label, count, caption }: { values: number[]; baseline: number; label: string; count: string; caption: (i: number) => ReactNode }) {
  const [hover, setHover] = useState<number | null>(null);
  const low = Math.min(baseline, ...values);
  const high = Math.max(baseline, ...values);
  const span = high - low || 1;
  const x = (i: number) => (i / (values.length - 1)) * CURVE.width;
  const y = (v: number) => CURVE.pad + (1 - (v - low) / span) * (CURVE.height - 2 * CURVE.pad);
  const line = values.map((v, i) => `${x(i)},${y(v)}`).join(' ');
  return (
    <figure className="relative grid gap-1">
      <svg
        viewBox={`0 0 ${CURVE.width} ${CURVE.height}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={label}
        className="h-48 w-full"
        onPointerMove={(event) => {
          const box = event.currentTarget.getBoundingClientRect();
          setHover(Math.round(((event.clientX - box.left) / box.width) * (values.length - 1)));
        }}
        onPointerLeave={() => setHover(null)}
      >
        <line x1="0" x2={CURVE.width} y1={y(baseline)} y2={y(baseline)} className="stroke-rule" strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />
        <polygon points={`0,${y(baseline)} ${line} ${CURVE.width},${y(baseline)}`} className="fill-ink/[0.07]" />
        <polyline points={line} fill="none" className="stroke-ink" strokeWidth="1.5" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
        {hover !== null && <line x1={x(hover)} x2={x(hover)} y1="0" y2={CURVE.height} className="stroke-ink-2" vectorEffect="non-scaling-stroke" />}
      </svg>
      <figcaption className="flex h-4 justify-between text-2xs text-muted">
        {hover === null ? <span>{t('Survole la courbe pour lire chaque point.')}</span> : <span>{caption(hover)}</span>}
        <span>{count}</span>
      </figcaption>
    </figure>
  );
}

const DAY = dateFormat({ timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });

// The cumulative result trade after trade, in money or in R.
export function TradeCurve({ points, unit, currency }: { points: CurvePoint[]; unit: 'money' | 'r'; currency: ListingCurrency }) {
  const values = [0, ...points.map((p) => (unit === 'money' ? p.pnl : p.r))];
  const render = (v: number) => (unit === 'money' ? formatMoney(v, currency, true) : formatR(v, true));
  return (
    <Curve
      values={values}
      baseline={0}
      label={t('Résultat cumulé : {total} après {trades}', { total: render(values.at(-1)!), trades: t('{count} trade', { count: points.length }) })}
      count={t('{count} trade', { count: points.length })}
      caption={(i) => {
        // The curve starts at zero, before the first trade.
        if (i === 0) return t('Avant le premier trade');
        const { trade } = points[i - 1]!;
        return (
          <>
            {trade.symbol}, {t('{label} :', { label: DATE_TIME.format(trade.closedAt) })}{' '}
            <span className={signClass(unit === 'money' ? trade.pnl : (trade.r ?? 0))}>
              {unit === 'money' ? <Money value={trade.pnl} currency={currency} signed /> : trade.r === null ? t('sans R') : formatR(trade.r, true)}
            </span>
            , {t('cumul')} <span className="text-ink">{unit === 'money' ? <Money value={values[i]!} currency={currency} signed /> : formatR(values[i]!, true)}</span>
          </>
        );
      }}
    />
  );
}

// The account's value at each close, as IBKR's Flex statements give it. `count` names its points when they are not days
// (the lab's sessions).
export function AccountCurve({ stats, currency, count }: { stats: AccountStats; currency: ListingCurrency; count?: string }) {
  const money = (v: number) => formatMoney(v, currency);
  return (
    <Curve
      values={stats.days.map((d) => d.nav)}
      baseline={stats.start}
      label={t('Valeur du compte : de {from} à {to}', { from: money(stats.start), to: money(stats.end) })}
      count={count ?? t('{count} jour', { count: stats.days.length })}
      caption={(i) => {
        const day = stats.days[i]!;
        return (
          <>
            {t('{label} :', { label: DAY.format(Date.parse(day.day)) })} <span className="text-ink"><Money value={day.nav} currency={currency} /></span>
            {day.flows !== 0 && t(', dont {amount} de dépôt ou retrait', { amount: formatMoney(day.flows, currency, true) })}
          </>
        );
      }}
    />
  );
}

