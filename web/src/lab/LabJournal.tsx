import { useState, type ReactNode } from 'react';
import type { LabNote, LabNoteKind, LabRun, LabStrategy, LabTurn } from '../../../shared/lab.ts';
import { msg, t, translated } from '../../../shared/i18n.ts';
import { Block } from '../analysis/performance-pieces.tsx';
import { dateFormat, type DateFormat } from '../format.ts';
// The shared formatter, never masked: a turn's cost is no account's money.
import { formatMoney } from '../../../shared/format.ts';
import { Markdown } from '../Markdown.tsx';
import { Segmented } from '../ui.tsx';
import { usePolled } from './use-lab.ts';
import { deskTimeZone } from '../../../shared/time.ts';
import { realTime } from '../../../shared/lab-universe.ts';
import type { SessionCounter } from './sessions.ts';
import { RulesCard } from './LabStrategy.tsx';

// Market days, in the desk's zone: the engine's, which the page learns at login.
export const DAY: DateFormat = { format: (at) => dateFormat({ timeZone: deskTimeZone, day: 'numeric', month: 'short', year: 'numeric' }).format(at) };
const SLOW_MS = 15_000;
const TURNS_SHOWN = 12;
const REVIEWS_SHOWN = 30;
const NOTE_KIND: Record<LabNoteKind, string> = translated({ turn: msg('Tour'), review: msg('Revue'), lesson: msg('Leçon') });
const TABS = ['turns', 'strategy', 'reviews'] as const;
type Tab = (typeof TABS)[number];

// The notes Hermes wrote while a turn was open: they belong to it. A note is dated by the run's clock, which stands
// still through a turn, not by the wall clock its openedAt and endedAt read.
export const notesOfTurn = (turn: LabTurn, notes: readonly LabNote[]) => notes.filter((n) => n.writtenAt === turn.clockStart);

type Props = {
  base: string;
  revision: string | null;
  run: LabRun;
  // The sessions between two of the run's bars, for what each turn's wake ran through.
  sessions: SessionCounter;
  turnCost: number;
  // The run's cap and the estimated cost of a turn, set from the turns' tab.
  controls: ReactNode;
  limits: string;
};

// Hermes' journal of a run, sorted into three tabs rather than three lists one after the other: each turn with what he
// wrote in it and what the clock ran through on its wake; his strategy, every version readable; his reviews and
// lessons apart from the turns' notes, which three hundred turns would bury them under.
export function LabJournal({ base, revision, run, sessions, turnCost, controls, limits }: Props) {
  const [tab, setTab] = useState<Tab>('turns');
  const { data: turns } = usePolled<LabTurn[]>(`${base}/turns?limit=${TURNS_SHOWN}`, SLOW_MS, revision);
  const { data: turnNotes } = usePolled<LabNote[]>(`${base}/notes?kind=turn&limit=${TURNS_SHOWN * 2}`, SLOW_MS, revision);
  const { data: strategies } = usePolled<LabStrategy[]>(`${base}/strategy`, SLOW_MS, revision);
  const { data: reviews } = usePolled<LabNote[]>(`${base}/notes?kind=review,lesson&limit=${REVIEWS_SHOWN}`, SLOW_MS, revision);
  const labels: Record<Tab, string> = {
    turns: t('Tours · {count}', { count: run.turns }),
    strategy: t('Stratégie · {version}', { version: run.strategyVersion === 0 ? '—' : `v${run.strategyVersion}` }),
    reviews: t('Revues et leçons · {count}', { count: reviews?.length ?? 0 }),
  };
  return (
    <Block
      id="lab-journal"
      title={t('Le journal de Hermes')}
      lead={t('Chaque tour avec ce qu’il y a écrit, sa stratégie et ses versions, ses revues et ses leçons.')}
      controls={<Segmented label={t('Partie du journal')} options={TABS.map((value) => ({ value, label: labels[value] }))} value={tab} onChange={setTab} size="sm" />}
    >
      {tab === 'turns' && <Turns turns={turns} notes={turnNotes ?? []} run={run} sessions={sessions} turnCost={turnCost} controls={controls} limits={limits} />}
      {tab === 'strategy' && <Strategies strategies={strategies} run={run} />}
      {tab === 'reviews' && <Reviews notes={reviews} run={run} />}
    </Block>
  );
}

function Turns({ turns, notes, run, sessions, turnCost, controls, limits }: { turns: LabTurn[] | null; notes: readonly LabNote[]; run: LabRun; sessions: SessionCounter; turnCost: number; controls: ReactNode; limits: string }) {
  const day = (at: number) => DAY.format(realTime(run, at));
  const durations = (turns ?? []).flatMap((turn) => (turn.endedAt !== null ? [turn.endedAt - turn.openedAt] : []));
  const minutesPerTurn = durations.length ? durations.reduce((sum, d) => sum + d, 0) / durations.length / 60_000 : null;
  return (
    <div className="grid gap-3">
      {controls}
      <p className="text-2xs text-muted">{limits}</p>
      <p className="text-2xs text-ink-2">
        {t('{count} tour joué', { count: run.turns })}, {t('≈ {cost} au prix réglé', { cost: formatMoney(run.turns * turnCost, 'EUR') })}
        {minutesPerTurn !== null && `, ${t('{minutes} min par tour en moyenne', { minutes: minutesPerTurn.toFixed(1) })}`}
        {`, ${t('{cost} si le plafond est atteint', { cost: formatMoney(run.maxTurns * turnCost, 'EUR') })}`}
      </p>
      {!turns || turns.length === 0 ? (
        <p className="text-ink-2">{t('Aucun tour joué.')}</p>
      ) : (
        <ol className="grid gap-2 text-2xs">
          {turns.map((turn, i) => {
            const written = notesOfTurn(turn, notes);
            const ran = turn.clockEnd === null ? null : sessions(turn.clockStart, turn.clockEnd);
            return (
              // The latest open; the others fold to their line and their summary.
              <li key={`${turn.n}:${turn.openedAt}`} className="border-t border-rule pt-2">
                <details open={i === 0}>
                  <summary className="cursor-pointer marker:text-muted">
                    <span className="text-ink-2">
                      <span className="font-bold text-ink">{t('Tour {n}', { n: turn.n })}</span> · {day(turn.clockStart)}
                      {turn.clockEnd !== null && turn.clockEnd !== turn.clockStart && ` → ${day(turn.clockEnd)}`}
                      {ran !== null && <span title={t('Les séances que l’horloge a passées à ce réveil, une par bougie du run.')}>{` · ${t('{count} séance', { count: ran })}`}</span>}
                      {turn.wake && ` · ${t('réveil')} ${turn.wake.bars !== undefined ? t('{count} séance', { count: turn.wake.bars }) : ''}${turn.wake.onFill ? ` ${t('à l’exécution')}` : ''}${turn.wake.levels?.length ? ` ${t('à un niveau')}` : ''}`}
                      {turn.endedAt === null && ` · ${t('en cours')}`}
                    </span>
                    {turn.summary && <span className="mt-0.5 block max-w-prose text-ink">{turn.summary}</span>}
                  </summary>
                  <div className="mt-2 grid gap-2 border-l-2 border-rule pl-4">
                    {written.map((note) => (
                      <div key={note.id} className="max-w-prose">
                        <Markdown text={note.body} />
                      </div>
                    ))}
                    {turn.events.length > 0 && (
                      <div className="grid gap-0.5">
                        <p className="text-muted">{t('Pendant le réveil')}</p>
                        <ul className="grid gap-0.5 text-ink-2">
                          {turn.events.map((e, j) => (
                            <li key={j}>
                              {t('{label} :', { label: day(e.at) })} {e.text}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {written.length === 0 && turn.events.length === 0 && <p className="text-muted">{t('Rien d’autre à ce tour.')}</p>}
                  </div>
                </details>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

function Strategies({ strategies, run }: { strategies: LabStrategy[] | null; run: LabRun }) {
  if (!strategies || strategies.length === 0) return <p className="text-ink-2">{t('Pas encore de stratégie : Hermes l’écrit à son premier tour.')}</p>;
  const [current, ...before] = strategies;
  return (
    <div className="grid gap-4">
      <article className="grid gap-3">
        <p className="text-2xs text-muted">
          <span className="font-bold text-ink-2">{t('v{version}, en vigueur', { version: current!.version })}</span>, {DAY.format(realTime(run, current!.writtenAt))} — {current!.reason}
        </p>
        <Version strategy={current!} />
      </article>
      {before.length > 0 && (
        <ol className="grid gap-1 text-2xs">
          {before.map((s) => (
            <li key={s.version} className="border-t border-rule pt-1.5">
              <details>
                <summary className="cursor-pointer text-ink-2 marker:text-muted">
                  <span className="font-bold">v{s.version}</span>, {DAY.format(realTime(run, s.writtenAt))} — {s.reason}
                </summary>
                <div className="mt-2">
                  <Version strategy={s} />
                </div>
              </details>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

// A version: its rules, as a trader would follow them, beside Hermes' research note.
const Version = ({ strategy }: { strategy: LabStrategy }) => (
  <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
    <RulesCard strategy={strategy} />
    <section aria-label={t('Note de recherche de Hermes')} className="grid gap-1.5 border-l-2 border-rule-strong pl-4">
      <h3 className="text-2xs font-bold tracking-wide text-muted uppercase">{t('Note de recherche')}</h3>
      <div className="max-w-prose">
        <Markdown text={strategy.body} />
      </div>
    </section>
  </div>
);

function Reviews({ notes, run }: { notes: LabNote[] | null; run: LabRun }) {
  if (!notes || notes.length === 0) return <p className="text-ink-2">{t('Pas encore de revue ni de leçon : le moteur exige une revue tous les 10 trades clos ou à 5 % de perte de valeur depuis la version, et Hermes écrit une leçon quand un trade lui en apprend une.')}</p>;
  return (
    <ol className="grid gap-4">
      {notes.map((note) => (
        <li key={note.id} className="border-l-2 border-rule pl-4">
          <p className="text-2xs text-muted">
            <span className="font-bold text-ink-2">{NOTE_KIND[note.kind]}</span>, {DAY.format(realTime(run, note.writtenAt))}
          </p>
          <div className="mt-1 max-w-prose">
            <Markdown text={note.body} />
          </div>
        </li>
      ))}
    </ol>
  );
}
