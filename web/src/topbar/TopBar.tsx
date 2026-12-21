import { useEffect, useEffectEvent, useState, type ReactNode } from 'react';
import { QUOTES_COPY } from '../../../shared/copy.ts';
import type { Account, Company, Instrument, Period, ChartSession } from '../../../shared/schemas.ts';
import { CompanyMenu } from './CompanyMenu.tsx';
import { ContextMenu } from './ContextMenu.tsx';
import { AccountStrip } from '../shell/AccountStrip.tsx';
import { AccountSwitcher } from '../shell/AccountSwitcher.tsx';
import { accountChoice } from '../../../shared/schemas.ts';
import { Clocks } from './Clocks.tsx';
import type { IndicatorTemplate } from '../chart/chart-prefs.ts';
import type { IndicatorName, IndicatorSetting } from '../chart/indicator-catalog.ts';
import { SearchIcon, Segmented, toolClass, WarningIcon } from '../ui.tsx';
import { IndicatorCatalog } from './IndicatorCatalog.tsx';
import { IndicatorTemplates } from './IndicatorTemplates.tsx';
import { LayoutMenu } from './LayoutMenu.tsx';
import type { Layout } from '../shell/layouts.ts';
import { PeriodPicker, PeriodPrompt } from './PeriodPicker.tsx';
import { Logo, Wordmark } from '../shell/Brand.tsx';
import { setIncognito, useIncognito } from '../incognito.ts';
import { msg, t, translated } from '../../../shared/i18n.ts';

import type { View } from '../shell/views.ts';
import { deskDay } from '../../../shared/time.ts';
const CAMERA_ICON = (
  <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round">
    <path d="M2.5 6h3l1.5-2h4L12.5 6h3v8.5h-13z" />
    <circle cx="9" cy="10" r="2.6" />
  </svg>
);
// Short enough for the bar; the full wording sits in the tooltip.
const QUOTES_TAG = translated({ realtime: null, delayed: msg('Différé 15 min'), alpaca: msg('Différé 15 min'), unavailable: msg('Indisponible') } as const);

// Between two groups of the bar, with room on each side: a group reads as one.
const Divider = () => <span aria-hidden="true" className="mx-1.5 h-5 w-px bg-rule" />;

// The eye beside the settings' cog, on every view and every width: every amount of the desk hidden behind a mask, for
// a screen shown or shared; the percentages, prices and quantities stay. Lit while it hides, as the cog is while open.
function IncognitoToggle() {
  const hidden = useIncognito();
  return (
    <button
      type="button"
      aria-pressed={hidden}
      aria-label={hidden ? t('Afficher les montants') : t('Masquer les montants')}
      title={hidden ? t('Montants masqués : clique pour les afficher') : t('Masquer tous les montants du poste')}
      onClick={() => setIncognito(!hidden)}
      className={`${toolClass} ${hidden ? 'bg-raised text-set hover:text-set' : ''}`}
    >
      <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
        <path d="M1.5 9C4 4.5 14 4.5 16.5 9C14 13.5 4 13.5 1.5 9Z" />
        <circle cx="9" cy="9" r="2" />
        {hidden && <path d="M3 15L15 3" />}
      </svg>
    </button>
  );
}

type Props = {
  // Shown under the bar, at its middle.
  caution: ReactNode;
  view: View;
  // On a phone, what stands in the chart's place: the bar without the chart's tools; on « Maintenant », without the
  // account's figures either, which the screen itself says.
  front: 'now' | 'lists' | null;
  onView: (view: View) => void;
  instrument: Instrument;
  company: Company | null;
  // On the Simulation, why the company's reports are not there: said in their place rather than left out.
  companyMissing?: string | null;
  account: Account | null;
  locked: boolean;
  // Opens the symbol search, with what was typed on the chart.
  onSearch: (query: string) => void;
  periods: PeriodControls;
  indicators: IndicatorControls;
  templates: TemplateControls;
  layouts: LayoutControls;
  // The chart as an image, shown before it is saved or copied.
  onSnapshot: () => void;
};

// The chart's settings the bar changes, a group per menu.
type PeriodControls = {
  period: Period;
  favorites: readonly Period[];
  onPeriod: (period: Period) => void;
  onFavorites: (periods: Period[]) => void;
  session: ChartSession;
  onSession: (session: ChartSession) => void;
};
type IndicatorControls = {
  list: readonly IndicatorSetting[];
  onAdd: (name: IndicatorName) => void;
  onRemove: (name: IndicatorName) => void;
  onSettings: (name: IndicatorName) => void;
};
type TemplateControls = {
  list: readonly IndicatorTemplate[];
  onSave: (name: string) => void;
  onApply: (id: string) => void;
  onFavorite: (id: string) => void;
  onRemove: (id: string) => void;
};
type LayoutControls = { list: readonly Layout[]; onSave: (name: string) => void; onApply: (layout: Layout) => void; onRemove: (name: string) => void };

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement && target.closest('input, textarea, select, [contenteditable="true"], dialog') !== null;

const SESSION_OPTIONS = translated([
  { value: 'regular', label: 'RTH', title: msg('Séance régulière seulement (RTH)') },
  { value: 'extended', label: 'ETH', title: msg('Avec la nuit, le pré-marché et l’après-bourse (ETH)') },
] as const satisfies readonly { value: ChartSession; label: string; title: string }[]);

export function TopBar(props: Props) {
  const { view, front, instrument, locked } = props;
  const sectorLine = props.company ? [props.company.sector, props.company.industry, props.company.country].filter(Boolean).join(' · ') : '';
  const [typedPeriod, setTypedPeriod] = useState<string | null>(null);
  const [catalogOpen, setCatalogOpen] = useState(false);
  const chartView = view === 'chart';

  // Typing on the chart, TradingView style: a letter opens the search with it, a digit asks for a unit of time.
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (!chartView || locked || event.ctrlKey || event.metaKey || event.altKey || isTyping(event.target)) return;
    if (/^[a-z]$/i.test(event.key)) props.onSearch(event.key);
    else if (/^\d$/.test(event.key)) setTypedPeriod(event.key);
    else return;
    event.preventDefault();
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKey(event);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);

  const quotes = QUOTES_TAG[instrument.quotes];
  const quotesTitle = QUOTES_COPY[instrument.quotes] ?? undefined;
  const quotesWarn = instrument.quotes === 'delayed' || instrument.quotes === 'unavailable';

  return (
    <header className="panel-metal relative col-span-full flex flex-wrap items-center gap-x-1 gap-y-1 border-b border-rule bg-panel px-3 py-1.5 max-desk:pt-[max(6px,env(safe-area-inset-top,0px))] desk:flex-nowrap">
      {/* The mark always; its name once the bar has room for it. */}
      <span className="mr-1 flex items-center gap-2" title="Flight Desk">
        <Logo size={26} />
        <Wordmark className="hidden text-[17px] min-[1760px]:inline" />
      </span>
      {/* On a phone (under the desk breakpoint) the bar is three rows: the stock with the cog, the tools in a row that
          scrolls sideways, then the account. */}
      <div className={chartView ? 'contents max-desk:flex max-desk:min-w-0 max-desk:flex-1 max-desk:items-center max-desk:gap-1 max-desk:overflow-hidden' : 'hidden'}>
        <Divider />
        <button
          type="button"
          disabled={locked}
          onClick={() => props.onSearch('')}
          aria-label={t('Valeur : {symbol}, {name}. Changer de valeur', { symbol: instrument.symbol, name: instrument.name })}
          title={`${t('Changer de valeur (ou tape son nom sur le graphique)')}${sectorLine ? `\n${sectorLine}` : ''}`}
          className="touch flex h-8 min-w-0 items-center gap-2.5 rounded-[4px] border border-rule bg-night px-2.5 hover:border-muted min-[1680px]:min-w-24 min-[1680px]:shrink-[50] disabled:opacity-60 max-desk:shrink max-desk:overflow-hidden"
        >
          <SearchIcon size={14} />
          <span className="text-[15px] font-bold tracking-wide text-ink max-desk:truncate">{instrument.symbol}</span>
          {/* Under 1680 px the name gives way, so the bar keeps to one row, and above it is the first cut short; the ticker and
              the title still name the stock. */}
          <span className="hidden max-w-32 truncate text-2xs text-ink-2 min-[1680px]:inline">{instrument.name}</span>
        </button>
        {/* On a phone the report and the quotes' state give way: the ticket says both, and the row keeps the cog. */}
        {props.company && (
          <div className="desk:contents max-desk:hidden">
            <CompanyMenu company={props.company} today={deskDay(Date.now())} />
          </div>
        )}
        {!props.company && props.companyMissing && (
          // Short, or at 1600 px it pushed the clocks over the tools: the title says why.
          <span title={props.companyMissing} className="mr-2 text-2xs whitespace-nowrap text-muted max-desk:hidden">
            {t('Résultats : n. d.')}
          </span>
        )}
        <div className="desk:contents max-desk:hidden">
          <ContextMenu symbol={instrument.symbol} />
        </div>
        {quotes && (
          // A state, not a button: no frame, an icon and the word, as every status.
          <span title={quotesTitle} className={`flex items-center gap-1 text-2xs whitespace-nowrap max-desk:hidden ${quotesWarn ? 'text-warning' : 'text-muted'}`}>
            {quotesWarn && <WarningIcon />}
            {quotes}
          </span>
        )}
      </div>
      {/* The tools in a row of their own that scrolls sideways when the window is narrow: on the desk the bar never wraps,
          on a phone the row is the second one. */}
      <div className={chartView ? `flex min-w-0 shrink items-center gap-1 overflow-x-auto [scrollbar-width:none] max-desk:order-3 max-desk:w-full max-desk:[&>:first-child]:hidden ${front ? 'max-desk:hidden' : ''}` : 'hidden'}>
        <Divider />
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
      </div>
      {/* On a phone it gives its row to the chart, whose position line tells the result; every other screen shows it. */}
      <div className={`ml-auto flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 max-desk:order-4 max-desk:ml-0 max-desk:w-full max-desk:flex-nowrap max-desk:overflow-x-auto max-desk:[scrollbar-width:none] ${chartView && front !== 'lists' ? 'max-desk:hidden' : ''}`}>
        {/* Under 1600 px the clocks give way: the bar keeps to one row on a laptop, the account strip leads it. */}
        <div className="hidden min-[1600px]:contents">
          <Clocks />
          <Divider />
        </div>
        <AccountStrip account={props.account} />
      </div>
      {/* Always on screen, whatever the view or the width: the account's lamp and the eye; the settings too, among the
          views' « Plus » on a phone. */}
      <div className="ml-3 flex shrink-0 items-center gap-3 max-desk:order-2 max-desk:ml-auto max-desk:gap-2">
        {props.account && <AccountSwitcher mode={accountChoice(props.account)} connected={props.account.connected} feed={props.account.feed} />}
        <IncognitoToggle />
        <button
          type="button"
          aria-label={t('Réglages')}
          aria-pressed={view === 'settings'}
          title={t('Réglages : connexion de Hermes')}
          // A second click goes back to the chart.
          onClick={() => props.onView(view === 'settings' ? 'chart' : 'settings')}
          className={`flex h-7 w-7 items-center justify-center rounded-control hover:bg-raised max-desk:hidden ${view === 'settings' ? 'bg-raised text-set' : 'text-ink-2 hover:text-ink'}`}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </svg>
        </button>
      </div>

      {props.caution}
      <PeriodPrompt typed={typedPeriod} onChange={props.periods.onPeriod} onClose={() => setTypedPeriod(null)} />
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
    </header>
  );
}
