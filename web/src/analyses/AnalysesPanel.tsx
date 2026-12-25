import { useEffect, useId, useMemo, useRef, useState, type ReactNode, type Ref } from 'react';
import { QUESTION_MAX, type AnalysisBias, type AnalysisKind, type ChartAnalysis, type CoachingNote, type PlanHit } from '../../../shared/schemas.ts';
import { BIAS_CLASS, Markdown } from '../Markdown.tsx';
import { verdictOf } from '../../../shared/notices.ts';
import { usePhone } from '../shell/use-phone.ts';
import { Cross, Dialog, Menu, WarningIcon } from '../ui.tsx';
import { DATE_TIME } from '../format.ts';
import { formatPct, formatQuote } from '../../../shared/format.ts';
import { periodTitle } from '../topbar/periods.ts';
import { t } from '../../../shared/text.ts';
import { API } from '../../../shared/api.ts';
import { moveOf, SCORE_SESSIONS, type AnalysisRecord } from '../../../shared/analysis-record.ts';
import { getJson } from '../api.ts';
import { useDataSources } from '../settings/DataSourcesForm.tsx';
import { DATA_SETTINGS_BLOCK, openSettings } from '../shell/open-settings.ts';
import { useEngineData } from '../use-engine.ts';
import { NoteEntry } from '../journal/JournalView.tsx';

// A move after an analysis, signed its bias' way: +3,2 %.
const movePercent = (move: number) => formatPct(move, 1, true);

// Hermes' record, read again as the conversation grows: an answer may have been scored since.
function useAnalysisRecord(exchanges: number): AnalysisRecord | null {
  const [record, setRecord] = useState<AnalysisRecord | null>(null);
  useEffect(() => {
    let gone = false;
    getJson<AnalysisRecord>(`${API.analyses}/record`).then((found) => !gone && setRecord(found), () => undefined);
    return () => {
      gone = true;
    };
  }, [exchanges]);
  return record;
}

export const BIAS_LABEL: Record<AnalysisBias, string> = { haussier: 'bullish', baissier: 'bearish', neutre: 'neutral' };
const PLAN_HIT_LABEL: Record<PlanHit, string> = { target: 'target first', stop: 'stop first', neither: 'neither' };
const PLAN_HIT_CLASS: Record<PlanHit, string> = { target: 'text-good-ink', stop: 'text-critical-ink', neither: '' };

// Hermes' record in a line: each figure with its count, a count alone under the threshold.
function recordLine({ minCalls, horizons, plans }: AnalysisRecord): string | null {
  const parts = horizons
    .filter((h) => h.calls > 0)
    .map((h) =>
      h.right === null
        ? t('{count} calls after {sessions} sessions', { count: h.calls, sessions: h.sessions })
        : t('{right}/{calls} right after {sessions} sessions ({move} on average)', { right: h.right, calls: h.calls, sessions: h.sessions, move: movePercent(h.averageMovePct!) }),
    );
  if (plans.calls > 0)
    parts.push(
      plans.hits === null
        ? t('{count} plans scored', { count: plans.calls })
        : t('plans out of {calls}: target first {target}, stop first {stop}, neither {neither}', { calls: plans.calls, ...plans.hits }),
    );
  if (parts.length === 0) return null;
  const few = horizons.some((h) => h.calls > 0 && h.right === null) || (plans.calls > 0 && plans.hits === null);
  return `${t('Hermes’ record: {record}', { record: parts.join(' · ') })}${few ? ` (${t('no rate under {min} calls', { min: minCalls })})` : ''}`;
}

// Hermes' mark, the caduceus: the herald's winged staff, two serpents about it. His bubble's sign, the head of his
// window and of each of his answers, the empty conversation's sign, and what breathes while he is on the chart.
export const Caduceus = ({ size }: { size: number }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
    <path d="M8 3.5v11" />
    <circle cx="8" cy="2" r="1" fill="currentColor" stroke="none" />
    <path d="M8 4.6C6.6 2.9 4.3 3.1 3 4.7M8 4.6c1.4-1.7 3.7-1.5 5 .1" />
    <path d="M4.6 6.6c0-1.7 6.8-1.7 6.8 0s-6.8 1.7-6.8 3.4 6.8 1.7 6.8 3.4" />
    <path d="M11.4 6.6c0-1.7-6.8-1.7-6.8 0s6.8 1.7 6.8 3.4-6.8 1.7-6.8 3.4" />
  </svg>
);

// Hermes' bubble, fixed at the foot of the screen on the right: an annunciator lit gold, dark glass whatever the theme
// (`hermes-bubble`), its glow wider once pointed at or while his window is open. His mark breathes while he is on the
// chart; the answers come in while the window was closed are counted on it. A click opens or closes the window.
export function HermesBubble({ open, pending, unread, onToggle, ref }: { open: boolean; pending: boolean; unread: number; onToggle: () => void; ref?: Ref<HTMLButtonElement> }) {
  const status = pending ? 'Hermes is analysing the chart…' : unread > 0 ? t('{count} answers from Hermes to read', { count: unread }) : null;
  return (
    <button
      ref={ref}
      type="button"
      aria-expanded={open}
      title={status ?? 'Ask Hermes'}
      onClick={onToggle}
      className="hermes-bubble fixed right-4 bottom-4 z-40 grid size-12 place-items-center rounded-full border hover:-translate-y-px motion-reduce:transition-none"
    >
      <span className="sr-only">
        Ask Hermes
        {status && `, ${status}`}
      </span>
      <span aria-hidden="true" className={`hermes-bubble-mark ${pending ? 'motion-safe:animate-pulse' : ''}`}>
        <Caduceus size={24} />
      </span>
      {unread > 0 && (
        <span aria-hidden="true" className="hermes-bubble-count absolute -top-1 -right-1 min-w-4 rounded-full px-1 text-center text-[10px] leading-4 font-bold tabular-nums">
          {unread}
        </span>
      )}
    </button>
  );
}

// Hermes' answer just in, told at the top of the screen, under the bar, until it is read: his mark, the stock, the
// bias and the verdict's first line; a click brings the chart of the stock, on the analysis' unit of time, with his
// window open on it. A request given up tells its reason the same way, in the colour of a failure.
export function AnalysisBanner({ analysis, onOpen, onClose }: { analysis: ChartAnalysis; onOpen: () => void; onClose: () => void }) {
  const failed = analysis.status === 'failed';
  return (
    <div
      role="status"
      className={`fixed top-14 max-desk:top-[calc(env(safe-area-inset-top,0px)+8px)] left-1/2 z-50 flex w-[min(640px,calc(100vw-32px))] -translate-x-1/2 items-center gap-2 rounded-window border bg-panel py-2 pr-1.5 pl-3 text-ink shadow-dialog ${failed ? 'border-critical' : 'border-hermes/60'}`}
    >
      <button type="button" onClick={onOpen} aria-label={t('Open the analysis of {symbol} on the chart', { symbol: analysis.symbol })} className="flex min-w-0 flex-1 items-center gap-3 rounded-control text-left hover:bg-raised">
        <span className={`shrink-0 ${failed ? 'text-critical-ink' : 'text-hermes'}`}>{failed ? <WarningIcon size={16} /> : <Caduceus size={18} />}</span>
        <span className="grid min-w-0">
          <span className="font-bold">
            {failed
              ? t('No answer from Hermes on {symbol}', { symbol: analysis.symbol })
              : t('Analysis of {symbol} on {period}: {bias}', { symbol: analysis.symbol, period: periodTitle(analysis.period), bias: analysis.bias ? BIAS_LABEL[analysis.bias] : 'no bias' })}
          </span>
          <span className="truncate text-2xs text-ink-2">{failed ? analysis.answer : verdictOf(analysis.answer)}</span>
        </span>
      </button>
      <button type="button" onClick={onClose} aria-label="Close the banner" className="grid size-7 shrink-0 place-items-center rounded-control text-muted hover:text-ink">
        <Cross />
      </button>
    </div>
  );
}

// Hermes' window, over his bubble: his mark and his name on the bar that moves it, the conversation under. Not modal,
// the chart stays live beside it; kept mounted, the question being typed survives its closing; Escape closes it.
// The window's two sizes: beside the chart, or large, for a long analysis read at ease. The large one takes the height
// under the bar and widens to the left from the corner it sits in.
const WINDOW_SIZE = {
  normal: { width: 'w-[min(400px,calc(100vw-32px))]', height: 'h-[min(640px,calc(100dvh-120px))]' },
  large: { width: 'w-[min(960px,calc(100vw-32px))]', height: 'h-[calc(100dvh-120px)]' },
};

// On a phone, a page of its own between the bar and the tabs, kept mounted too.
export function HermesWindow({ open, onClose, children }: { open: boolean; onClose: () => void; children: ReactNode }) {
  const [large, setLarge] = useState(false);
  const size = WINDOW_SIZE[large ? 'large' : 'normal'];
  if (usePhone()) {
    return (
      <section aria-label="Hermes" className={`col-start-1 row-start-2 min-h-0 min-w-0 flex-col bg-panel ${open ? 'flex' : 'hidden'}`}>
        {children}
      </section>
    );
  }
  return (
    <Dialog open={open} modal={false} keepMounted movable label="Hermes" onClose={onClose} className={`hermes-window top-auto! right-4! bottom-[76px]! left-auto! z-40 mx-0! ${size.width}`}>
      <div
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return;
          // Taken: the voice stays open.
          event.preventDefault();
          onClose();
        }}
        className={`flex flex-col ${size.height}`}
      >
        <div data-handle className="flex shrink-0 items-center justify-between border-b border-rule py-1 pr-1.5 pl-3">
          <h2 className="flex items-center gap-2 text-2xs text-hermes">
            <Caduceus size={14} />
            Hermes
          </h2>
          <div className="flex items-center">
            <button
              type="button"
              aria-pressed={large}
              aria-label={large ? 'Shrink Hermes’ window' : 'Enlarge Hermes’ window'}
              title={large ? 'Shrink Hermes’ window' : 'Enlarge Hermes’ window'}
              onClick={() => setLarge(!large)}
              className="touch grid size-7 place-items-center rounded-control text-muted hover:text-ink"
            >
              <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                {large ? <path d="M1.5 12.5l4-4M5.5 12V8.5H2M12.5 1.5l-4 4M8.5 2v3.5H12" /> : <path d="M8.5 1.5h4v4M12.5 1.5l-4 4M5.5 12.5h-4v-4M1.5 12.5l4-4" />}
              </svg>
            </button>
            <button type="button" aria-label="Close Hermes’ window" onClick={onClose} className="touch grid size-7 place-items-center rounded-control text-muted hover:text-ink">
              <Cross />
            </button>
          </div>
        </div>
        {children}
      </div>
    </Dialog>
  );
}

// What an analysis puts on the chart: there now, or to be shown.
const showsWhat = ({ chosenIndicators, drawingIds }: ChartAnalysis, onChart: boolean) => {
  const names = chosenIndicators.map((i) => i.name).join(', ');
  const drawn = drawingIds.length > 0 ? t('{count} drawings', { count: drawingIds.length }) : null;
  return [names && (onChart ? names : t('{names} in place of the indicators', { names })), drawn].filter(Boolean).join(', ');
};

type Props = {
  hidden: boolean;
  symbol: string;
  period: ChartAnalysis['period'];
  // How many indicators the chart shows: they go with the question.
  shownIndicators: number;
  list: ChartAnalysis[] | null;
  error: string | null;
  asking: boolean;
  // Standard: the chart as shown is the brief. Elliott: the template, the count, the two scenarios.
  onAsk: (question: string, kind: AnalysisKind) => void;
  // What the chart shows of an analysis: the whole of it (its unit, its indicators, its drawings), its drawings only, or nothing.
  onChart: (analysis: ChartAnalysis) => 'whole' | 'drawings' | false;
  // What he drew as he answered, kept off the chart until shown.
  waiting: number;
  onShowWaiting: () => void;
  onClear: () => void;
  onRemove: (analysis: ChartAnalysis) => void;
  // Its indicators in place of the chart's, its drawings shown; its drawings off the chart.
  onShow: (analysis: ChartAnalysis) => void;
  onHide: () => void;
  // Its plan made the ticket's: entry, stop and target on the chart, the ticket open.
  onPlan: (analysis: ChartAnalysis) => void;
  // On a phone, what opens his voice, when it is on.
  voice?: ReactNode;
};

// One choice of the menu, the message or a framed analysis: its name, what it reads in a few words, the whole in its
// tooltip. Picking it only chooses what the button sends.
function AnalysisChoice({ menu, name, hint, picked, locked = false, onPick }: { menu: string; name: string; hint: string; picked: boolean; locked?: boolean; onPick: () => void }) {
  return (
    <button type="button" role="menuitemradio" aria-checked={picked} popoverTarget={menu} popoverTargetAction="hide" onClick={onPick} className={`grid rounded-control px-2 py-1.5 text-left hover:bg-raised ${picked ? 'bg-raised' : ''}`}>
      <span className={locked ? 'text-muted' : 'text-ink'}>
        {picked ? '✓ ' : ''}
        {name}
      </span>
      <span className={`text-2xs ${locked ? 'text-warning' : 'text-muted'}`}>{hint}</span>
    </button>
  );
}

// An analysis brought onto the chart, its drawings taken off it as long as they are there: each button always does
// something the trader sees. Under a phone's page the chart is out of sight: it is shown again, whatever is on it.
function ShowOnChart({ analysis, onChart, onShow, onHide }: { analysis: ChartAnalysis; onChart: ReturnType<Props['onChart']>; onShow: () => void; onHide: () => void }) {
  const shows = usePhone() || onChart !== 'whole';
  const hides = onChart && analysis.drawingIds.length > 0;
  // One button that changes its words, and keeps the focus: gone with a button, Escape would not reach the window.
  const first = useRef<HTMLButtonElement>(null);
  return (
    <div className="flex flex-wrap items-center gap-2">
      {(shows || hides) && (
        <button ref={first} type="button" onClick={shows ? onShow : onHide} className="btn btn-secondary btn-sm">
          {shows ? 'Show on the chart' : 'Hide from the chart'}
        </button>
      )}
      {shows && hides && (
        <button
          type="button"
          onClick={() => {
            first.current?.focus();
            onHide();
          }}
          className="btn btn-secondary btn-sm"
        >
          Hide from the chart
        </button>
      )}
      <span className="text-2xs text-muted">{showsWhat(analysis, onChart === 'whole')}</span>
    </div>
  );
}

// Hermes' window's content: a conversation with him on the stock on screen, read as a chat, the oldest exchange first
// and the question field below, the last answer kept in view. Each question goes with the chart and the exchanges
// before it; cleared, the next one starts fresh.
// How long Hermes has been on it: a sentence that changes with the minutes, and warns past the usual few.
const SLOW_AFTER_MIN = 8;
const waitedFor = (ms: number) => {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return 'Hermes is analysing the chart…';
  if (minutes < SLOW_AFTER_MIN) return t('Hermes has been on the chart for {count} minutes…', { count: minutes });
  return t('Hermes has been at it for {count} minutes: longer than usual. Cancel and ask again if nothing comes.', { count: minutes });
};

// Hermes' notes about the stock on the chart (a conversation at the desk on it, its line of the weekly dossier), folded
// above the conversation; all his notes are in the journal.
function StockNotes({ symbol }: { symbol: string }) {
  const notes = useEngineData<CoachingNote[]>(API.coaching).data?.filter((note) => note.symbol === symbol) ?? [];
  if (notes.length === 0) return null;
  return (
    <details className="border-b border-rule px-3 py-1.5 text-2xs">
      <summary className="cursor-pointer text-ink-2 hover:text-ink">{t('Hermes’ notes on {symbol} ({count})', { symbol, count: notes.length })}</summary>
      <ol className="mt-2 grid max-h-56 gap-4 overflow-y-auto pb-2">
        {notes.map((note) => (
          <NoteEntry key={note.id} note={note} />
        ))}
      </ol>
    </details>
  );
}

export function AnalysesPanel({ hidden, symbol, period, shownIndicators, list, error, asking, onAsk, onChart, waiting, onShowWaiting, onClear, onRemove, onShow, onHide, onPlan, voice }: Props) {
  const phone = usePhone();
  // The clock of the waits, once a half-minute.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!list?.some((a) => a.status === 'pending')) return;
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [list]);
  const [question, setQuestion] = useState('');
  // What the button sends: a message of the conversation, or one of the framed analyses picked in the menu, for one
  // send; then back to the message, so that Enter never launches a whole analysis by surprise.
  const [kind, setKind] = useState<AnalysisKind>('chat');
  // Unknown yet, taken as given: the engine refuses the analysis anyway without the key.
  const fundamentalsReady = useDataSources()?.fundamentals.configured ?? true;
  const KIND_NAME: Record<AnalysisKind, string> = { chat: 'Message', standard: 'Standard analysis', elliott: 'Elliott analysis', fundamental: 'Fundamental analysis' };
  const [clearing, setClearing] = useState(false);
  // A message, or one of the framed analyses with the text typed as its focus.
  const launch = (what: AnalysisKind, extra: string) => {
    if (what === 'chat' || what === 'standard') onAsk(extra, what);
    else if (what === 'elliott') onAsk(`Full Elliott analysis: the whole wave count, the Elliott Wave template’s indicators, the two bullish and bearish scenarios as drawing sets.${extra ? ` ${extra}` : ''}`, 'elliott');
    else onAsk(`Full fundamental analysis: valuation, growth, profitability, results and risks, with the Fonda template’s indicators.${extra ? ` ${extra}` : ''}`, 'fundamental');
  };
  const analysisMenu = `${useId()}-analysis`;
  const thread = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const exchanges = list?.filter((a) => a.status === 'done').length ?? 0;
  const record = useAnalysisRecord(exchanges);
  const recordText = record && recordLine(record);
  // The engine lists the newest first; a conversation reads from the oldest.
  const ordered = useMemo(() => (list ? [...list].reverse() : null), [list]);
  const last = ordered?.at(-1);
  // A question asked, an answer come in, the window opened: the end of the conversation in view, 0 in a column laid out
  // from its foot. A frame later: the window is shown by its own effect, after this one, and has no height before.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      if (thread.current) thread.current.scrollTop = 0;
    });
    return () => cancelAnimationFrame(frame);
  }, [last?.id, last?.status, hidden]);
  // The window opened: the question field ready to type in. Not on a phone, whose keyboard would cover the conversation.
  useEffect(() => {
    if (hidden || phone) return;
    const frame = requestAnimationFrame(() => field.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [hidden]);
  const recordRead = recordText && (
    <p className="text-2xs text-muted" title="Analyses on daily charts and longer. A bias is right when the price went its way; a plan is judged on the first level hit within 20 sessions.">
      {recordText}
    </p>
  );
  // What goes with the next question.
  const context = (
    <span className="text-2xs text-muted">
      {t('{symbol}, {period}, {indicators} and the visible range, {context}', {
        symbol,
        period: periodTitle(period),
        indicators: t('{count} indicators', { count: shownIndicators }),
        context: exchanges > 0 ? t('with the {count} previous exchanges', { count: exchanges }) : 'new conversation',
      })}
    </span>
  );
  return (
    <div className={hidden ? 'hidden' : 'flex min-h-0 flex-1 flex-col'}>
      {(list?.length ?? 0) > 0 && (
        <div className="flex min-h-9 flex-wrap items-center gap-2 border-b border-rule px-3 py-1.5 text-2xs text-ink-2">
          {clearing ? (
            <>
              <span>{t('Clear the conversation on {symbol} and Hermes’ drawings? Yours stay.', { symbol })}</span>
              <button
                type="button"
                onClick={() => {
                  setClearing(false);
                  onClear();
                }}
                className="btn btn-secondary btn-sm"
              >
                Clear
              </button>
              <button type="button" onClick={() => setClearing(false)} className="btn btn-secondary btn-sm">
                Keep
              </button>
            </>
          ) : (
            <>
              <button type="button" onClick={() => setClearing(true)} className="touch ml-auto hover:text-ink">
                Clear the conversation
              </button>
            </>
          )}
        </div>
      )}
      {/* Mounted with the window: the notes read again each time it opens. */}
      {!hidden && <StockNotes symbol={symbol} />}
      {/* Laid out from its foot: what loads after (the notes above, the record under the question) takes its room from the
          top, and the end of the answer, "Make a plan" with it, stays in view. */}
      <div ref={thread} className="flex min-h-0 flex-1 flex-col-reverse overflow-y-auto">
      {/* On a phone they go with the conversation: the foot is the thumb's. */}
      {phone && (
        <div className="grid gap-1.5 px-3 py-3">
          {recordRead}
          {context}
        </div>
      )}
      <ol aria-label={t('Analyses of {symbol}', { symbol })} className="shrink-0 grow">
        {list?.length === 0 && (
          <li className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center text-2xs text-muted">
            <span className="text-hermes/60">
              <Caduceus size={40} />
            </span>
            {t('No analysis of {symbol} yet. Ask a question, or pick an analysis.', { symbol })}
            {/* The empty window as an invitation: the analyses one click away. */}
            <span className="flex flex-wrap justify-center gap-2">
              <button type="button" disabled={asking} onClick={() => launch('standard', '')} className="btn btn-secondary btn-sm">
                Standard analysis
              </button>
              <button type="button" disabled={asking} onClick={() => launch('elliott', '')} className="btn btn-secondary btn-sm">
                Elliott analysis
              </button>
              <button type="button" disabled={asking} onClick={() => (fundamentalsReady ? launch('fundamental', '') : openSettings(DATA_SETTINGS_BLOCK))} className="btn btn-secondary btn-sm">
                Fundamental analysis
              </button>
            </span>
          </li>
        )}
        {ordered?.map((analysis) => (
          <li key={analysis.id} className="grid gap-2 border-b border-rule px-3 py-3">
            <div className="flex items-center gap-2 text-2xs text-muted max-desk:flex-wrap max-desk:gap-y-0 max-desk:whitespace-nowrap">
              <span>{DATE_TIME.format(analysis.requestedAt)}</span>
              <span>{periodTitle(analysis.period)}</span>
              {analysis.bias && <span className={`font-bold capitalize ${BIAS_CLASS[analysis.bias]}`}>{BIAS_LABEL[analysis.bias]}</span>}
              {/* What the price did after it, signed its bias' way: green, the bias was right. */}
              {SCORE_SESSIONS.map((sessions) => {
                const move = moveOf(analysis, sessions);
                return move === null ? null : (
                  <span
                    key={sessions}
                    className={`tabular-nums ${move > 0 ? 'text-good-ink' : 'text-critical-ink'}`}
                    title={t('Price change {sessions} sessions after the analysis, positive if it followed the bias', { sessions })}
                  >
                    {movePercent(move)} · {t('{sessions} sessions', { sessions })}
                  </span>
                );
              })}
              {analysis.outcome.planHit && (
                <span className={PLAN_HIT_CLASS[analysis.outcome.planHit]} title="First plan level hit within 20 sessions; a day that hits both counts as the stop">
                  {PLAN_HIT_LABEL[analysis.outcome.planHit]}
                </span>
              )}
              <button
                type="button"
                aria-label="Delete the analysis and its drawings"
                title="Delete the analysis and its drawings"
                onClick={() => onRemove(analysis)}
                className="touch ml-auto grid size-6 place-items-center rounded-control hover:bg-raised hover:text-ink"
              >
                <Cross />
              </button>
            </div>
            <p className="justify-self-end rounded-control bg-raised px-2.5 py-1.5 text-ink">{analysis.question || 'Full chart analysis'}</p>
            {analysis.status === 'pending' ? (
              <div role="status" className="flex items-center gap-2 text-ink-2">
                {/* Hermes on his way: his mark breathes, still when the system asks for less motion. */}
                <span aria-hidden="true" className="shrink-0 text-hermes motion-safe:animate-pulse">
                  <Caduceus size={14} />
                </span>
                <span className="min-w-0 flex-1">{waitedFor(now - analysis.requestedAt)}</span>
                {/* Cancelled in the desk: Hermes is refused when it comes to write, and stops there. */}
                <button type="button" onClick={() => onRemove(analysis)} className="btn btn-secondary btn-sm shrink-0">
                  Cancel
                </button>
              </div>
            ) : analysis.status === 'failed' ? (
              // Given up by the engine: the reason, in the colour of a failure with its sign.
              <p role="alert" className="flex items-center gap-2 text-critical-ink">
                <WarningIcon />
                {analysis.answer}
              </p>
            ) : (
              <div className="grid gap-1.5">
                <div className="flex items-center gap-1.5 text-2xs text-hermes">
                  <Caduceus size={12} />
                  Hermes
                </div>
                <div className="border-l-2 border-hermes/40 pl-2.5">
                  <Markdown text={analysis.answer ?? ''} />
                </div>
              </div>
            )}
            {analysis.status === 'done' && (analysis.chosenIndicators.length > 0 || analysis.drawingIds.length > 0) && (
              <ShowOnChart analysis={analysis} onChart={onChart(analysis)} onShow={() => onShow(analysis)} onHide={onHide} />
            )}
            {analysis.status === 'done' && analysis.plan && analysis.bias !== 'neutre' && (
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" onClick={() => onPlan(analysis)} className="btn btn-primary btn-sm">
                  Make a plan
                </button>
                <span className="text-2xs text-muted">
                  {t('Entry {entry}, stop {stop}, target {target}', { entry: formatQuote(analysis.plan.entry), stop: formatQuote(analysis.plan.stop), target: formatQuote(analysis.plan.target) })}
                </span>
              </div>
            )}
          </li>
        ))}
      </ol>
      </div>
      <form
        // Enter or the button: a message of the conversation, answered in a few plain lines, or the framed analysis
        // picked in the menu, the text typed as a focus.
        onSubmit={(event) => {
          event.preventDefault();
          const extra = question.trim();
          if (kind === 'chat' && extra === '') return;
          launch(kind, extra);
          setQuestion('');
          setKind('chat');
        }}
        className="grid gap-2 border-t border-rule px-3 py-3"
      >
        {error && (
          <p role="alert" className="text-2xs text-critical">
            {error}
          </p>
        )}
        {waiting > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={onShowWaiting} className="btn btn-secondary btn-sm">
              Show on the chart
            </button>
            <span className="text-2xs text-muted">{t('{count} drawings by Hermes', { count: waiting })}</span>
          </div>
        )}
        <textarea
          ref={field}
          aria-label="Question to Hermes"
          value={question}
          onChange={(event) => setQuestion(event.target.value)}
          onKeyDown={(event) => {
            // Enter sends, Shift+Enter goes to the line, as in a chat.
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }}
          rows={2}
          // Never a greyed button, as on the login screen: the field says it is empty when a message is sent; an analysis
          // goes without a text.
          required={kind === 'chat'}
          maxLength={QUESTION_MAX}
          placeholder={kind === 'chat' ? 'Write to Hermes…' : t('{kind}: anything to focus on?', { kind: KIND_NAME[kind] })}
          className="field resize-y px-2 py-1.5"
        />
        {!phone && recordRead}
        <div className="flex flex-wrap items-center justify-between gap-2">
          {!phone && context}
          {/* The button is the call to action, primary and the form's only submit (Enter); the menu beside it only
              chooses what it sends. */}
          <div className="flex items-center gap-2 max-desk:w-full max-desk:justify-between">
            <Menu id={analysisMenu} label="Choose what the button sends" className="btn btn-secondary btn-sm" button={<>{kind === 'chat' ? 'Analysis' : KIND_NAME[kind]} ▾</>}>
              <div role="menu" aria-label="Choose what the button sends" className="grid">
                <AnalysisChoice menu={analysisMenu} name="Message" hint="An answer in a few lines" picked={kind === 'chat'} onPick={() => setKind('chat')} />
                <AnalysisChoice
                  menu={analysisMenu}
                  name="Standard analysis"
                  hint="The chart on screen: structure, levels, scenarios"
                  picked={kind === 'standard'}
                  onPick={() => setKind('standard')}
                />
                <AnalysisChoice
                  menu={analysisMenu}
                  name="Elliott analysis"
                  hint="Wave count, two scenarios drawn"
                  picked={kind === 'elliott'}
                  onPick={() => setKind('elliott')}
                />
                {/* Without Eulerpool's key, still in the menu: it says what it needs and leads to where it is given. */}
                <AnalysisChoice
                  menu={analysisMenu}
                  name="Fundamental analysis"
                  hint={fundamentalsReady ? 'Valuation, growth, margins, risks' : 'Needs the free Eulerpool key: Settings › Data'}
                  picked={kind === 'fundamental'}
                  locked={!fundamentalsReady}
                  onPick={() => (fundamentalsReady ? setKind('fundamental') : openSettings(DATA_SETTINGS_BLOCK))}
                />
              </div>
            </Menu>
            <button type="submit" disabled={asking} className="btn btn-primary btn-sm">
              {asking ? 'Sending…' : kind === 'chat' ? 'Send' : 'Launch the analysis'}
            </button>
          </div>
          {voice}
        </div>
      </form>
    </div>
  );
}
