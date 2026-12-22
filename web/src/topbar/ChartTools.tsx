import { useState } from 'react';
import type { ChartSession, Period } from '../../../shared/schemas.ts';
import type { IndicatorTemplate } from '../chart/chart-prefs.ts';
import type { IndicatorName, IndicatorSetting } from '../chart/indicator-catalog.ts';
import { RESET_ICON } from '../chart/ToolRail.tsx';
import { usePhone } from '../shell/use-phone.ts';
import { Menu, Segmented, toolClass, toolRow } from '../ui.tsx';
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
  // The chart's scales put back, for a phone; the desk has it at the foot of the chart's rail.
  onReset: () => void;
  // The chart on the whole screen of a phone: its units, and nothing else under it.
  unitsOnly: boolean;
};

const PHONE_MENU = 'chart-tools';
// Units a phone's row holds beside its menus, at 360 px wide.
const PHONE_PERIODS = 5;

// The chart's tools: in the bar at the top on the desk; under the chart on a phone, where the units keep the row and the
// rest is named in full in a menu, nothing out of sight.
export function ChartTools(props: Props) {
  const [catalogOpen, setCatalogOpen] = useState(false);
  const phone = usePhone();
  const count = props.indicators.list.length;
  // On a phone, what is picked in a menu opened over the tools' closes both.
  const done = () => phone && document.getElementById(PHONE_MENU)?.hidePopover();
  // Time: the unit of the candles, and the hours shown, the regular session (RTH) or with the extended hours (ETH).
  const periods = <PeriodPicker period={props.periods.period} favorites={props.periods.favorites} onChange={props.periods.onPeriod} onFavorites={props.periods.onFavorites} fits={phone ? PHONE_PERIODS : undefined} />;
  const session = <Segmented label={t('Séance')} options={SESSION_OPTIONS} value={props.periods.session} onChange={props.periods.onSession} size="sm" className="shrink-0" />;
  // What is read on it: the indicators and their templates. The chart's own look (candles, scale, view) sits at the foot
  // of the chart's left rail.
  const indicators = (
    <button
      type="button"
      onClick={() => {
        done();
        setCatalogOpen(true);
      }}
      aria-label={count > 0 ? t('Indicateurs, {count} sur le graphique', { count }) : t('Indicateurs')}
      title={t('Indicateurs')}
      className={phone ? toolRow : toolClass}
    >
      <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
        <path d="M2 13c2.5 0 3-8 5.5-8S10 12 12.5 12 15 7 16 6" />
      </svg>
      {/* Under 1536 px the word gives way, as the stock's name does, so the bar keeps to one row. */}
      <span className={phone ? 'flex-1' : 'hidden 2xl:inline'}>{t('Indicateurs')}</span>
      {count > 0 && <span className="rounded-full bg-raised px-1.5 text-2xs tabular-nums text-ink-2">{count}</span>}
    </button>
  );
  const templates = (
    <IndicatorTemplates
      {...props.templates}
      onSave={(name) => {
        props.templates.onSave(name);
        done();
      }}
      onApply={(id) => {
        props.templates.onApply(id);
        done();
      }}
      templates={props.templates.list}
      hasIndicators={count > 0}
      named={phone}
    />
  );
  // The workspace: the layouts saved, a capture.
  const layouts = (
    <LayoutMenu
      layouts={props.layouts.list}
      onSave={(name) => {
        props.layouts.onSave(name);
        done();
      }}
      onApply={(layout) => {
        props.layouts.onApply(layout);
        done();
      }}
      onRemove={props.layouts.onRemove}
      named={phone}
    />
  );
  const snapshot = (
    <button
      type="button"
      onClick={() => {
        done();
        props.onSnapshot();
      }}
      aria-label={t('Capture du graphique')}
      title={t('Capture du graphique (Alt+S)')}
      className={phone ? toolRow : toolClass}
    >
      {CAMERA_ICON}
      {phone && t('Capture du graphique')}
    </button>
  );
  if (phone && props.unitsOnly) return periods;
  return (
    <>
      {periods}
      {phone ? (
        <Menu id={PHONE_MENU} label={t('Outils du graphique')} button={t('Outils')} className="btn btn-secondary mx-1 shrink-0 px-2.5">
          <div className="grid w-64">
            <div className="touch flex items-center justify-between px-3 text-ink-2">
              {t('Séance')}
              {session}
            </div>
            {indicators}
            {templates}
            {layouts}
            {snapshot}
            <button
              type="button"
              onClick={() => {
                done();
                props.onReset();
              }}
              className={toolRow}
            >
              {RESET_ICON}
              {t('Réinitialiser la vue')}
            </button>
          </div>
        </Menu>
      ) : (
        <>
          {session}
          <Divider />
          {indicators}
          {templates}
          <Divider />
          {layouts}
          {snapshot}
        </>
      )}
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
