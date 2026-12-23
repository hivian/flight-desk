import { useEffect, useEffectEvent, useState, type ReactNode } from 'react';
import { QUOTES_COPY, SESSION_COPY } from '../../../shared/copy.ts';
import type { Account, Company, Instrument, Period, Quote } from '../../../shared/schemas.ts';
import { tickRule } from '../../../shared/risk.ts';
import { formatPct, formatPrice, signClass } from '../format.ts';
import { CompanyMenu } from './CompanyMenu.tsx';
import { ContextMenu } from './ContextMenu.tsx';
import { AccountStrip } from '../shell/AccountStrip.tsx';
import { AccountSwitcher } from '../shell/AccountSwitcher.tsx';
import { accountChoice } from '../../../shared/schemas.ts';
import { Clocks } from './Clocks.tsx';
import { SearchIcon, toolClass, WarningIcon } from '../ui.tsx';
import { Divider } from './ChartTools.tsx';
import { PeriodPrompt } from './PeriodPicker.tsx';
import { Logo, Wordmark } from '../shell/Brand.tsx';
import { MoreViews, type Front } from '../shell/ViewNav.tsx';
import { setIncognito, useIncognito } from '../incognito.ts';
import { msg, t, translated } from '../../../shared/i18n.ts';

import type { View } from '../shell/views.ts';
import { deskDay } from '../../../shared/time.ts';
// Short enough for the bar; the full wording sits in the tooltip.
const QUOTES_TAG = translated({ realtime: null, delayed: msg('Différé 15 min'), alpaca: msg('Différé 15 min'), unavailable: msg('Indisponible') } as const);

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
  // account's figures either, which the screen itself says; with Hermes as over the chart, the stock he is asked about.
  front: Front | null;
  onView: (view: View) => void;
  instrument: Instrument;
  company: Company | null;
  // On the Simulation, why the company's reports are not there: said in their place rather than left out.
  companyMissing?: string | null;
  account: Account | null;
  locked: boolean;
  // Opens the symbol search, with what was typed on the chart.
  onSearch: (query: string) => void;
  onPeriod: (period: Period) => void;
  // The chart's tools; none on a phone, where they sit under the chart.
  tools: ReactNode;
  // On a phone's chart, the stock's last price and its day, in the place of the desk's mark.
  quote: Quote | null;
};

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement && target.closest('input, textarea, select, [contenteditable="true"], dialog') !== null;

export function TopBar(props: Props) {
  const { view, front, instrument, locked } = props;
  const sectorLine = props.company ? [props.company.sector, props.company.industry, props.company.country].filter(Boolean).join(' · ') : '';
  const [typedPeriod, setTypedPeriod] = useState<string | null>(null);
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
  const { quote } = props;
  const phoneChart = chartView && (front === null || front === 'hermes');

  return (
    // Held in place on a phone, of one flat colour: iOS 26 blurs the top of an installed page that has no such bar.
    <header className="panel-metal relative col-span-full max-desk:sticky max-desk:top-0 max-desk:bg-none flex flex-wrap items-center gap-x-1 gap-y-1 border-b border-rule bg-panel px-3 py-1.5 max-desk:pt-[max(6px,env(safe-area-inset-top,0px))] desk:flex-nowrap">
      {/* The mark always, but over a phone's chart, where the price takes its room; its name once the bar has room for it. */}
      <span className={`mr-1 flex items-center gap-2 ${phoneChart ? 'max-desk:hidden' : ''}`} title="Flight Desk">
        <Logo size={26} />
        <Wordmark className="hidden text-[17px] min-[1760px]:inline" />
      </span>
      {/* On a phone (under the desk breakpoint) the bar is one row, the stock and its price; the account's under it. */}
      <div className={chartView ? 'contents max-desk:flex max-desk:min-w-0 max-desk:flex-1 max-desk:items-center max-desk:gap-1 max-desk:overflow-hidden max-desk:[&>:first-child]:hidden' : 'hidden'}>
        <Divider />
        <button
          type="button"
          disabled={locked}
          onClick={() => props.onSearch('')}
          aria-label={t('Valeur : {symbol}, {name}. Changer de valeur', { symbol: instrument.symbol, name: instrument.name })}
          title={`${t('Changer de valeur (ou tape son nom sur le graphique)')}${sectorLine ? `\n${sectorLine}` : ''}`}
          // On a phone the frame is not the finger's 44 px: an icon as the bar's others, or a frame around the ticker alone.
          className="touch flex h-8 min-w-0 items-center gap-2.5 rounded-[4px] border border-rule bg-night px-2.5 hover:border-muted min-[1680px]:min-w-24 min-[1680px]:shrink-[50] disabled:opacity-60 max-desk:shrink max-desk:justify-center max-desk:overflow-hidden max-desk:border-0 max-desk:bg-transparent max-desk:px-0 max-desk:text-ink-2"
        >
          <span className={phoneChart ? 'max-desk:hidden' : 'contents'}>
            <SearchIcon size={14} />
          </span>
          <span className={`text-[15px] font-bold tracking-wide text-ink max-desk:truncate max-desk:rounded-[4px] max-desk:border max-desk:border-rule max-desk:bg-night max-desk:px-2.5 max-desk:py-1 ${phoneChart ? '' : 'max-desk:hidden'}`}>{instrument.symbol}</span>
          {/* Under 1680 px the name gives way, so the bar keeps to one row, and above it is the first cut short; the ticker and
              the title still name the stock. */}
          <span className="hidden max-w-32 truncate text-2xs text-ink-2 min-[1680px]:inline">{instrument.name}</span>
        </button>
        {phoneChart && quote && (
          <p aria-label={t('Dernier prix')} className="ml-2 min-w-0 leading-tight tabular-nums desk:hidden">
            <span className="block truncate text-base font-bold">{formatPrice(quote.last, tickRule(instrument))}</span>
            {quote.previousClose !== null && quote.previousClose > 0 && (
              <span className={`block text-2xs whitespace-nowrap ${signClass(quote.last - quote.previousClose)}`}>{formatPct((quote.last / quote.previousClose - 1) * 100, 2, true)}{quote.session !== 'regular' && <span className="ml-1.5 text-muted">{SESSION_COPY[quote.session].tag}</span>}</span>
            )}
          </p>
        )}
        {/* On a phone the report and the quotes' state give way: the ticket says the report, and the row keeps the lamp. */}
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
      {/* The tools in a row that scrolls sideways when the window is narrow: the bar never wraps. */}
      <div className={chartView && props.tools ? 'flex min-w-0 shrink items-center gap-1 overflow-x-auto [scrollbar-width:none]' : 'hidden'}>
        <Divider />
        {props.tools}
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
          views of « Plus » on a phone, where the stock's price leaves it the room. */}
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
        {!phoneChart && (
          <div className="desk:hidden">
            <MoreViews view={view} onView={props.onView} />
          </div>
        )}
      </div>

      {props.caution}
      <PeriodPrompt typed={typedPeriod} onChange={props.onPeriod} onClose={() => setTypedPeriod(null)} />
    </header>
  );
}
