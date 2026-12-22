import { useEffect, useId, useMemo, useRef, useState, type ReactNode, type Ref } from 'react';
import { QUESTION_MAX, type AnalysisBias, type AnalysisKind, type ChartAnalysis, type CoachingNote, type PlanHit } from '../../../shared/schemas.ts';
import { BIAS_CLASS, Markdown } from '../Markdown.tsx';
import { usePhone } from '../shell/use-phone.ts';
import { Dialog, Menu, WarningIcon } from '../ui.tsx';
import { DATE_TIME } from '../format.ts';
import { formatPct, formatQuote } from '../../../shared/format.ts';
import { PERIOD_TITLE } from '../topbar/periods.ts';
import { msg, t, translated } from '../../../shared/i18n.ts';
import { API } from '../../../shared/api.ts';
import { moveOf, netMoveOf, SCORE_SESSIONS, type AnalysisRecord } from '../../../shared/analysis-record.ts';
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

export const BIAS_LABEL: Record<AnalysisBias, string> = translated({ haussier: msg('haussier'), baissier: msg('baissier'), neutre: msg('neutre') });
const PLAN_HIT_LABEL: Record<PlanHit, string> = translated({ target: msg('objectif d’abord'), stop: msg('stop d’abord'), neither: msg('ni l’un ni l’autre') });
const PLAN_HIT_CLASS: Record<PlanHit, string> = { target: 'text-good-ink', stop: 'text-critical-ink', neither: '' };

// Hermes' record in a line: each figure with its count, a count alone under the threshold.
function recordLine({ minCalls, horizons, plans }: AnalysisRecord): string | null {
  const parts = horizons
    .filter((h) => h.calls > 0)
    .map((h) =>
      h.right === null
        ? t('{count} appel à {sessions} séances', { count: h.calls, sessions: h.sessions })
        : t('{right}/{calls} justes à {sessions} séances ({net} net en moyenne)', { right: h.right, calls: h.calls, sessions: h.sessions, net: movePercent(h.averageNetPct!) }),
    );
  if (plans.calls > 0)
    parts.push(
      plans.hits === null
        ? t('{count} plan noté', { count: plans.calls })
        : t('plans sur {calls} : objectif d’abord {target}, stop d’abord {stop}, ni l’un ni l’autre {neither}', { calls: plans.calls, ...plans.hits }),
    );
  if (parts.length === 0) return null;
  const few = horizons.some((h) => h.calls > 0 && h.right === null) || (plans.calls > 0 && plans.hits === null);
  return `${t('Bilan de Hermes contre le S&P 500 : {record}', { record: parts.join(' · ') })}${few ? ` (${t('aucun taux sous {min} appels', { min: minCalls })})` : ''}`;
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
  const status = pending ? t('Hermes analyse le graphique…') : unread > 0 ? t('{count} réponse de Hermes à lire', { count: unread }) : null;
  return (
    <button
      ref={ref}
      type="button"
      aria-expanded={open}
      title={status ?? t('Demander à Hermes')}
      onClick={onToggle}
      className="hermes-bubble fixed right-4 bottom-4 z-40 grid size-12 place-items-center rounded-full border hover:-translate-y-px motion-reduce:transition-none"
    >
      <span className="sr-only">
        {t('Demander à Hermes')}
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
  const verdict = (analysis.answer ?? '').split('\n').find((line) => line.trim() !== '' && !line.startsWith('#'))?.trim() ?? '';
  return (
    <div
      role="status"
      className={`fixed top-14 max-desk:top-[calc(env(safe-area-inset-top,0px)+8px)] left-1/2 z-50 flex w-[min(640px,calc(100vw-32px))] -translate-x-1/2 items-center gap-2 rounded-window border bg-panel py-2 pr-1.5 pl-3 text-ink shadow-dialog ${failed ? 'border-critical' : 'border-hermes/60'}`}
    >
      <button type="button" onClick={onOpen} aria-label={t('Ouvrir l’analyse de {symbol} sur le graphique', { symbol: analysis.symbol })} className="flex min-w-0 flex-1 items-center gap-3 rounded-control text-left hover:bg-raised">
        <span className={`shrink-0 ${failed ? 'text-critical-ink' : 'text-hermes'}`}>{failed ? <WarningIcon size={16} /> : <Caduceus size={18} />}</span>
        <span className="grid min-w-0">
          <span className="font-bold">
            {failed
              ? t('Analyse de {symbol} abandonnée', { symbol: analysis.symbol })
              : t('Analyse de {symbol} en {period} : {bias}', { symbol: analysis.symbol, period: PERIOD_TITLE[analysis.period], bias: analysis.bias ? BIAS_LABEL[analysis.bias] : t('sans biais') })}
          </span>
          <span className="truncate text-2xs text-ink-2">{failed ? analysis.answer : verdict}</span>
        </span>
      </button>
      <button type="button" onClick={onClose} aria-label={t('Fermer le bandeau')} className="grid size-7 shrink-0 place-items-center rounded-control text-muted hover:text-ink">
        ✕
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
      <section aria-label={t('Hermes')} className={`col-start-1 row-start-2 min-h-0 min-w-0 flex-col bg-panel ${open ? 'flex' : 'hidden'}`}>
        {children}
      </section>
    );
  }
  return (
    <Dialog open={open} modal={false} keepMounted movable label={t('Hermes')} onClose={onClose} className={`hermes-window top-auto! right-4! bottom-[76px]! left-auto! z-40 mx-0! ${size.width}`}>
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
            {t('Hermes')}
          </h2>
          <div className="flex items-center">
            <button
              type="button"
              aria-pressed={large}
              aria-label={large ? t('Réduire la fenêtre de Hermes') : t('Agrandir la fenêtre de Hermes')}
              title={large ? t('Réduire la fenêtre de Hermes') : t('Agrandir la fenêtre de Hermes')}
              onClick={() => setLarge(!large)}
              className="touch grid size-7 place-items-center rounded-control text-muted hover:text-ink"
            >
              <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                {large ? <path d="M1.5 12.5l4-4M5.5 12V8.5H2M12.5 1.5l-4 4M8.5 2v3.5H12" /> : <path d="M8.5 1.5h4v4M12.5 1.5l-4 4M5.5 12.5h-4v-4M1.5 12.5l4-4" />}
              </svg>
            </button>
            <button type="button" aria-label={t('Fermer la fenêtre de Hermes')} onClick={onClose} className="touch grid size-7 place-items-center rounded-control text-muted hover:text-ink">
              ✕
            </button>
          </div>
        </div>
        {children}
      </div>
    </Dialog>
  );
}

// What showing an analysis puts on the chart, and whether its drawings are there now.
const showsWhat = ({ chosenIndicators, drawingIds }: ChartAnalysis, onChart: boolean) => {
  const parts = [
    chosenIndicators.length > 0 ? t('{names} à la place des indicateurs', { names: chosenIndicators.map((i) => i.name).join(', ') }) : null,
    drawingIds.length > 0 ? (onChart ? t('{count} tracé affiché', { count: drawingIds.length }) : t('{count} tracé masqué', { count: drawingIds.length })) : null,
  ];
  return parts.filter(Boolean).join(', ');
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
  // The analysis on the chart: its drawings shown, the others' hidden.
  shownId: string | null;
  onClear: () => void;
  onRemove: (analysis: ChartAnalysis) => void;
  // Its indicators in place of the chart's, its drawings shown.
  onShow: (analysis: ChartAnalysis) => void;
  // Its plan made the ticket's: entry, stop and target on the chart, the ticket open.
  onPlan: (analysis: ChartAnalysis) => void;
  // On a phone, what opens his voice, when it is on.
  voice?: ReactNode;
};

// One choice of the menu, the message or a framed analysis: its name, what it reads in a few words, the whole in its
// tooltip. Picking it only chooses what the button sends.
function AnalysisChoice({ menu, name, hint, title, picked, locked = false, onPick }: { menu: string; name: string; hint: string; title: string; picked: boolean; locked?: boolean; onPick: () => void }) {
  return (
    <button type="button" role="menuitemradio" aria-checked={picked} popoverTarget={menu} popoverTargetAction="hide" onClick={onPick} title={title} className={`grid rounded-control px-2 py-1.5 text-left hover:bg-raised ${picked ? 'bg-raised' : ''}`}>
      <span className={locked ? 'text-muted' : 'text-ink'}>
        {picked ? '✓ ' : ''}
        {name}
      </span>
      <span className={`text-2xs ${locked ? 'text-warning' : 'text-muted'}`}>{hint}</span>
    </button>
  );
}

// Hermes' window's content: a conversation with him on the stock on screen, read as a chat, the oldest exchange first
// and the question field below, the last answer kept in view. Each question goes with the chart and the exchanges
// before it; cleared, the next one starts fresh.
// How long Hermes has been on it: a sentence that changes with the minutes, and warns past the usual few.
const SLOW_AFTER_MIN = 8;
const waitedFor = (ms: number) => {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return t('Hermes analyse le graphique…');
  if (minutes < SLOW_AFTER_MIN) return t('Hermes analyse le graphique depuis {count} minute…', { count: minutes });
  return t('Hermes analyse depuis {count} minute : plus long que d’habitude. Annule et relance si rien ne vient.', { count: minutes });
};

// Hermes' notes about the stock on the chart (a conversation at the desk on it, its line of the weekly dossier), folded
// above the conversation; all his notes are in the journal.
function StockNotes({ symbol }: { symbol: string }) {
  const notes = useEngineData<CoachingNote[]>(API.coaching).data?.filter((note) => note.symbol === symbol) ?? [];
  if (notes.length === 0) return null;
  return (
    <details className="border-b border-rule px-3 py-1.5 text-2xs">
      <summary className="cursor-pointer text-ink-2 hover:text-ink">{t('Notes de Hermes sur {symbol} ({count})', { symbol, count: notes.length })}</summary>
      <ol className="mt-2 grid max-h-56 gap-4 overflow-y-auto pb-2">
        {notes.map((note) => (
          <NoteEntry key={note.id} note={note} />
        ))}
      </ol>
    </details>
  );
}

export function AnalysesPanel({ hidden, symbol, period, shownIndicators, list, error, asking, onAsk, shownId, onClear, onRemove, onShow, onPlan, voice }: Props) {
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
  const KIND_NAME: Record<AnalysisKind, string> = { chat: t('Message'), standard: t('Analyse standard'), elliott: t('Analyse Elliott'), fundamental: t('Analyse fondamentale') };
  const [clearing, setClearing] = useState(false);
  // A message, or one of the framed analyses with the text typed as its focus.
  const launch = (what: AnalysisKind, extra: string) => {
    if (what === 'chat' || what === 'standard') onAsk(extra, what);
    else if (what === 'elliott') onAsk(`${t('Analyse Elliott complète : comptage des vagues au complet, les indicateurs du gabarit Elliott Wave, les deux scénarios haussier et baissier en jeux de tracés.')}${extra ? ` ${extra}` : ''}`, 'elliott');
    else onAsk(`${t('Analyse fondamentale complète : valorisation, croissance, rentabilité, résultats et risques, avec les indicateurs du modèle Fonda.')}${extra ? ` ${extra}` : ''}`, 'fundamental');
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
    <p className="text-2xs text-muted" title={t('Analyses sur un jour et plus, biais jugé sur l’écart avec le S&P 500, plan sur le niveau touché en premier en 20 séances')}>
      {recordText}
    </p>
  );
  // What goes with the next question.
  const context = (
    <span className="text-2xs text-muted">
      {t('{symbol}, {period}, {indicators} et la plage affichée, {context}', {
        symbol,
        period: PERIOD_TITLE[period],
        indicators: t('{count} indicateur', { count: shownIndicators }),
        context: exchanges > 0 ? t('avec {count} échange précédent', { count: exchanges }) : t('conversation neuve'),
      })}
    </span>
  );
  return (
    <div className={hidden ? 'hidden' : 'flex min-h-0 flex-1 flex-col'}>
      {(list?.length ?? 0) > 0 && (
        <div className="flex min-h-9 flex-wrap items-center gap-2 border-b border-rule px-3 py-1.5 text-2xs text-ink-2">
          {clearing ? (
            <>
              <span>{t('Effacer la conversation sur {symbol} et les tracés de Hermes ? Les tiens restent.', { symbol })}</span>
              <button
                type="button"
                onClick={() => {
                  setClearing(false);
                  onClear();
                }}
                className="btn btn-secondary btn-sm"
              >
                {t('Effacer')}
              </button>
              <button type="button" onClick={() => setClearing(false)} className="btn btn-secondary btn-sm">
                {t('Garder')}
              </button>
            </>
          ) : (
            <>
              <span className="text-muted">{t('Conversation sur {symbol}', { symbol })}</span>
              <button type="button" onClick={() => setClearing(true)} className="touch ml-auto hover:text-ink">
                {t('Effacer la conversation')}
              </button>
            </>
          )}
        </div>
      )}
      {/* Mounted with the window: the notes read again each time it opens. */}
      {!hidden && <StockNotes symbol={symbol} />}
      {/* Laid out from its foot: what loads after (the notes above, the record under the question) takes its room from the
          top, and the end of the answer, « Faire un plan » with it, stays in view. */}
      <div ref={thread} className="flex min-h-0 flex-1 flex-col-reverse overflow-y-auto">
      {/* On a phone they go with the conversation: the foot is the thumb's. */}
      {phone && (
        <div className="grid gap-1.5 px-3 py-3">
          {recordRead}
          {context}
        </div>
      )}
      <ol aria-label={t('Analyses de {symbol}', { symbol })} className="shrink-0 grow">
        {list?.length === 0 && (
          <li className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center text-2xs text-muted">
            <span className="text-hermes/60">
              <Caduceus size={40} />
            </span>
            {t('Aucune analyse de {symbol}. Pose une question, ou lance une analyse complète du graphique affiché.', { symbol })}
            {/* The empty window as an invitation: the analyses one click away. */}
            <span className="flex flex-wrap justify-center gap-2">
              <button type="button" disabled={asking} onClick={() => launch('standard', '')} className="btn btn-secondary btn-sm">
                {t('Analyse standard')}
              </button>
              <button type="button" disabled={asking} onClick={() => launch('elliott', '')} className="btn btn-secondary btn-sm">
                {t('Analyse Elliott')}
              </button>
              <button type="button" disabled={asking} onClick={() => (fundamentalsReady ? launch('fundamental', '') : openSettings(DATA_SETTINGS_BLOCK))} className="btn btn-secondary btn-sm">
                {t('Analyse fondamentale')}
              </button>
            </span>
          </li>
        )}
        {ordered?.map((analysis) => (
          <li key={analysis.id} className="grid gap-2 border-b border-rule px-3 py-3">
            <div className="flex items-center gap-2 text-2xs text-muted max-desk:flex-wrap max-desk:gap-y-0 max-desk:whitespace-nowrap">
              <span>{DATE_TIME.format(analysis.requestedAt)}</span>
              <span>{PERIOD_TITLE[analysis.period]}</span>
              {analysis.bias && <span className={`font-bold capitalize ${BIAS_CLASS[analysis.bias]}`}>{BIAS_LABEL[analysis.bias]}</span>}
              {/* What the price did after it, net of the market's move once read, signed its bias' way: green, the bias was right. */}
              {SCORE_SESSIONS.map((sessions) => {
                const net = netMoveOf(analysis, sessions);
                const move = net ?? moveOf(analysis, sessions);
                return move === null ? null : (
                  <span
                    key={sessions}
                    className={`tabular-nums ${move > 0 ? 'text-good-ink' : 'text-critical-ink'}`}
                    title={
                      net === null
                        ? t('Cours {sessions} séances après, par rapport à la clôture du jour de l’analyse', { sessions })
                        : t('Écart avec le S&P 500 sur les {sessions} séances après le jour de l’analyse, dans le sens du biais', { sessions })
                    }
                  >
                    {movePercent(move)} · {t('{sessions} séances', { sessions })}
                  </span>
                );
              })}
              {analysis.outcome.planHit && (
                <span className={PLAN_HIT_CLASS[analysis.outcome.planHit]} title={t('Le niveau du plan touché en premier dans les 20 séances : un jour qui touche les deux compte pour le stop')}>
                  {PLAN_HIT_LABEL[analysis.outcome.planHit]}
                </span>
              )}
              <button
                type="button"
                aria-label={t('Supprimer l’analyse et ses tracés')}
                title={t('Supprimer l’analyse et ses tracés')}
                onClick={() => onRemove(analysis)}
                className="touch ml-auto grid size-6 place-items-center rounded-control hover:bg-raised hover:text-ink"
              >
                ✕
              </button>
            </div>
            <p className="justify-self-end rounded-control bg-raised px-2.5 py-1.5 text-ink">{analysis.question || t('Analyse complète du graphique')}</p>
            {analysis.status === 'pending' ? (
              <div role="status" className="flex items-center gap-2 text-ink-2">
                {/* Hermes on his way: his mark breathes, still when the system asks for less motion. */}
                <span aria-hidden="true" className="shrink-0 text-hermes motion-safe:animate-pulse">
                  <Caduceus size={14} />
                </span>
                <span className="min-w-0 flex-1">{waitedFor(now - analysis.requestedAt)}</span>
                {/* Cancelled in the desk: Hermes is refused when it comes to write, and stops there. */}
                <button type="button" onClick={() => onRemove(analysis)} className="btn btn-secondary btn-sm shrink-0">
                  {t('Annuler')}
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
                  {t('Hermes')}
                </div>
                <div className="border-l-2 border-hermes/40 pl-2.5">
                  <Markdown text={analysis.answer ?? ''} />
                </div>
              </div>
            )}
            {analysis.status === 'done' && (analysis.chosenIndicators.length > 0 || analysis.drawingIds.length > 0) && (
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" onClick={() => onShow(analysis)} className="btn btn-secondary btn-sm">
                  {t('Afficher sur le graphique')}
                </button>
                <span className="text-2xs text-muted">{showsWhat(analysis, analysis.id === shownId)}</span>
              </div>
            )}
            {analysis.status === 'done' && analysis.plan && analysis.bias !== 'neutre' && (
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" onClick={() => onPlan(analysis)} className="btn btn-primary btn-sm">
                  {t('Faire un plan')}
                </button>
                <span className="text-2xs text-muted">
                  {t('Entrée {entry}, stop {stop}, objectif {target}', { entry: formatQuote(analysis.plan.entry), stop: formatQuote(analysis.plan.stop), target: formatQuote(analysis.plan.target) })}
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
        <textarea
          ref={field}
          aria-label={t('Question à Hermes')}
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
          placeholder={kind === 'chat' ? t('Écris à Hermes…') : t('{kind} : une précision ?', { kind: KIND_NAME[kind] })}
          className="field resize-y px-2 py-1.5"
        />
        {!phone && recordRead}
        <div className="flex flex-wrap items-center justify-between gap-2">
          {!phone && context}
          {/* The button is the call to action, primary and the form's only submit (Enter); the menu beside it only
              chooses what it sends. */}
          <div className="flex items-center gap-2 max-desk:w-full max-desk:justify-between">
            <Menu id={analysisMenu} label={t('Choisir ce que le bouton envoie')} className="btn btn-secondary btn-sm" button={<>{kind === 'chat' ? t('Analyse') : KIND_NAME[kind]} ▾</>}>
              <div role="menu" aria-label={t('Choisir ce que le bouton envoie')} className="grid">
                <AnalysisChoice menu={analysisMenu} name={t('Message')} hint={t('Une réponse courte dans la conversation')} title={t('Un message dans la conversation : Hermes répond en quelques lignes, sans refaire l’analyse.')} picked={kind === 'chat'} onPick={() => setKind('chat')} />
                <AnalysisChoice
                  menu={analysisMenu}
                  name={t('Analyse standard')}
                  hint={t('Le graphique tel qu’affiché')}
                  title={t('Lecture du graphique tel qu’affiché : son unité, la plage en vue, tes indicateurs et tes tracés ; structure, momentum, participation, niveaux, scénarios.')}
                  picked={kind === 'standard'}
                  onPick={() => setKind('standard')}
                />
                <AnalysisChoice
                  menu={analysisMenu}
                  name={t('Analyse Elliott')}
                  hint={t('Comptage des vagues, deux scénarios')}
                  title={t('Comptage complet sur l’unité du graphique et celle du dessous, les indicateurs du gabarit Elliott Wave, les deux scénarios en jeux de tracés dans l’arbre des objets.')}
                  picked={kind === 'elliott'}
                  onPick={() => setKind('elliott')}
                />
                {/* Without Eulerpool's key, still in the menu: it says what it needs and leads to where it is given. */}
                <AnalysisChoice
                  menu={analysisMenu}
                  name={t('Analyse fondamentale')}
                  hint={fundamentalsReady ? t('Valorisation, croissance, rentabilité') : t('Demande la clé Eulerpool : Réglages › Données')}
                  title={
                    fundamentalsReady
                      ? t('L’entreprise et son prix, lus avec les indicateurs du modèle Fonda : valorisation au cours du jour, croissance et son accélération, marges, résultats et surprises, risques, et ce qu’il faut surveiller au prochain rapport.')
                      : t('Les chiffres de l’entreprise viennent d’Eulerpool : ajoute sa clé, gratuite, dans Réglages › Données.')
                  }
                  picked={kind === 'fundamental'}
                  locked={!fundamentalsReady}
                  onPick={() => (fundamentalsReady ? setKind('fundamental') : openSettings(DATA_SETTINGS_BLOCK))}
                />
              </div>
            </Menu>
            <button type="submit" disabled={asking} title={kind === 'chat' ? t('Un message dans la conversation : Hermes répond en quelques lignes, sans refaire l’analyse.') : KIND_NAME[kind]} className="btn btn-primary btn-sm">
              {asking ? t('Envoi…') : kind === 'chat' ? t('Envoyer') : t('Lancer l’analyse')}
            </button>
          </div>
          {voice}
        </div>
      </form>
    </div>
  );
}
