import { useState } from 'react';
import type { ChartSession, Period } from '../../../shared/schemas.ts';
import type { IndicatorTemplate } from '../chart/chart-prefs.ts';
import type { IndicatorName, IndicatorSetting } from '../chart/indicator-catalog.ts';
import { Segmented, toolClass } from '../ui.tsx';
import { IndicatorCatalog } from './IndicatorCatalog.tsx';
import { IndicatorTemplates } from './IndicatorTemplates.tsx';
import { LayoutMenu } from './LayoutMenu.tsx';
import type { Layout } from '../shell/layouts.ts';
import { PeriodPicker } from './PeriodPicker.tsx';
import { msg, t, translated } from '../../../shared/i18n.ts';

const CAMERA_ICON = (
  <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round">
    <path d="M2.5 6h3l1.5-2h4L12.5 6h3v8.5h-13z" />
    <circle cx="9" cy="10" r="2.6" />
  </svg>
);

// Between two groups of the bar, with room on each side: a group reads as one.
export const Divider = () => <span aria-hidden="true" className="mx-1.5 h-5 w-px bg-rule" />;

const SESSION_OPTIONS = translated([
  { value: 'regular', label: 'RTH', title: msg('Séance régulière seulement (RTH)') },
  { value: 'extended', label: 'ETH', title: msg('Avec la nuit, le pré-marché et l’après-bourse (ETH)') },
] as const satisfies readonly { value: ChartSession; label: string; title: string }[]);

// The chart's settings these tools change, a group per menu.
type Props = {
  periods: {
    period: Period;
    favorites: readonly Period[];
    onPeriod: (period: Period) => void;
    onFavorites: (periods: Period[]) => void;
    session: ChartSession;
    onSession: (session: ChartSession) => void;
  };
  indicators: {
    list: readonly IndicatorSetting[];
    onAdd: (name: IndicatorName) => void;
    onRemove: (name: IndicatorName) => void;
    onSettings: (name: IndicatorName) => void;
  };
  templates: {
    list: readonly IndicatorTemplate[];
    onSave: (name: string) => void;
    onApply: (id: string) => void;
    onFavorite: (id: string) => void;
    onRemove: (id: string) => void;
  };
  layouts: { list: readonly Layout[]; onSave: (name: string) => void; onApply: (layout: Layout) => void; onRemove: (name: string) => void };
  // The chart as an image, shown before it is saved or copied.
  onSnapshot: () => void;
};

// The chart's tools, in the bar at the top on the desk, under the chart on a phone.
export function ChartTools(props: Props) {
  const [catalogOpen, setCatalogOpen] = useState(false);
  return (
    <>
      {/* Time: the unit of the candles, and the hours shown, the regular session (RTH) or with the extended hours (ETH). */}
      <PeriodPicker period={props.periods.period} favorites={props.periods.favorites} onChange={props.periods.onPeriod} onFavorites={props.periods.onFavorites} />
      <Segmented
        label={t('Séance')}
        options={SESSION_OPTIONS}
        value={props.periods.session}
        onChange={props.periods.onSession}
        size="sm"
        className="shrink-0"
      />
      <Divider />
      {/* What is read on it: the indicators and their templates. The chart's own look (candles, scale, view) sits at
          the foot of the chart's left rail. */}
      <button
        type="button"
        onClick={() => setCatalogOpen(true)}
        aria-label={props.indicators.list.length > 0 ? t('Indicateurs, {count} sur le graphique', { count: props.indicators.list.length }) : t('Indicateurs')}
        title={t('Indicateurs')}
        className={toolClass}
      >
        <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
          <path d="M2 13c2.5 0 3-8 5.5-8S10 12 12.5 12 15 7 16 6" />
        </svg>
        {/* Under 1536 px the word gives way, as the stock's name does, so the bar keeps to one row. */}
        <span className="hidden 2xl:inline">{t('Indicateurs')}</span>
        {props.indicators.list.length > 0 && <span className="rounded-full bg-raised px-1.5 text-2xs tabular-nums text-ink-2">{props.indicators.list.length}</span>}
      </button>
      <IndicatorTemplates
        {...props.templates}
        templates={props.templates.list}
        hasIndicators={props.indicators.list.length > 0}
      />
      <Divider />
      {/* The workspace: the layouts saved, a capture. */}
      <LayoutMenu layouts={props.layouts.list} onSave={props.layouts.onSave} onApply={props.layouts.onApply} onRemove={props.layouts.onRemove} />
      <button type="button" onClick={props.onSnapshot} aria-label={t('Capture du graphique')} title={t('Capture du graphique (Alt+S)')} className={toolClass}>
        {CAMERA_ICON}
      </button>
      <IndicatorCatalog
        open={catalogOpen}
        settings={props.indicators.list}
        onAdd={props.indicators.onAdd}
        onRemove={props.indicators.onRemove}
        onSettings={(name) => {
          setCatalogOpen(false);
          props.indicators.onSettings(name);
        }}
        onClose={() => setCatalogOpen(false)}
      />
    </>
  );
}
