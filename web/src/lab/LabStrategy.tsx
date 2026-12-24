import type { ReactNode } from 'react';
import { API } from '../../../shared/api.ts';
import { t } from '../../../shared/text.ts';
import { LAB_DEFAULTS, type LabProof, type LabProposal, type LabRun, type LabRunStatus, type LabSetupRule, type LabStrategy } from '../../../shared/lab.ts';
import { realTime } from '../../../shared/lab-universe.ts';
import { deskTime } from '../../../shared/time.ts';
import { Block, dash } from '../analysis/performance-pieces.tsx';
import { formatPct } from '../format.ts';
import { DAY } from './LabJournal.tsx';
import { usePolled } from './use-lab.ts';

const SLOW_MS = 15_000;
const PROPOSALS_ASKED = 20;
// The fields of a setup's rules, in the order a trader would apply them.
const RULE_FIELDS = ['timeframe', 'universe', 'entry', 'stop', 'exit', 'size', 'invalidation'] as const satisfies readonly (keyof LabSetupRule)[];
const RULE_LABEL: Record<(typeof RULE_FIELDS)[number], string> = {
  timeframe: 'Timeframe',
  universe: 'Universe and filters',
  entry: 'Entry trigger',
  stop: 'Stop',
  exit: 'Exit or target',
  size: 'Size',
  invalidation: 'What voids the setup',
};
const RUN_STATUS: Record<LabRunStatus, string> = { ready: 'ready', playing: 'playing', paused: 'paused', done: 'done', stuck: 'stuck' };

// A strategy version as rules a trader could follow by hand, setup by setup, as Hermes wrote them; a version written
// before they existed sends to its note, never to fields guessed from it.
export function RulesCard({ strategy }: { strategy: LabStrategy }) {
  return (
    <section aria-label={t('Rules of v{version}', { version: strategy.version })} className="grid content-start gap-3 rounded-control border border-rule border-l-2 border-l-set bg-night/30 p-4">
      <h3 className="text-2xs font-bold tracking-wide text-muted uppercase">{t('Rules · v{version}', { version: strategy.version })}</h3>
      {!strategy.rules || strategy.rules.length === 0 ? (
        <p className="text-2xs text-ink-2">Rules not structured: see the note.</p>
      ) : (
        strategy.rules.map((rule) => (
          <div key={rule.setup} className="grid gap-1">
            <p className="font-bold text-ink">{rule.setup}</p>
            <dl className="grid gap-0 text-2xs">
              {RULE_FIELDS.map((field) => (
                <div key={field} className="grid grid-cols-1 gap-x-3 border-t border-rule py-1.5 sm:grid-cols-[9.5rem_1fr]">
                  <dt className="text-muted">{RULE_LABEL[field]}</dt>
                  <dd className={rule[field] ? 'text-ink' : 'text-muted'}>{rule[field] ?? `${dash} not given`}</dd>
                </div>
              ))}
            </dl>
          </div>
        ))
      )}
    </section>
  );
}

// played: run to its end, whatever its result, which the stage tells: a tick would read as passed.
type StageState = 'done' | 'played' | 'current' | 'pending';
const STAGE_RING: Record<StageState, string> = { done: 'border-good bg-good text-on-fill', played: 'border-ink-2 text-ink-2', current: 'border-set text-set', pending: 'border-rule-strong text-muted' };
const STAGE_TOP: Record<StageState, string> = { done: 'border-good', played: 'border-ink-2', current: 'border-set', pending: 'border-rule' };
// Of the drawdown's limit, the share past which the meter warns.
const NEAR_LIMIT = 0.8;

function Stage({ n, title, when, state, children }: { n: number; title: string; when: string; state: StageState; children: ReactNode }) {
  return (
    <li className={`grid min-w-0 content-start gap-2 border-t-2 pt-3 ${STAGE_TOP[state]}`}>
      <div className="flex items-center gap-2">
        <span aria-hidden="true" className={`grid size-6 shrink-0 place-items-center rounded-full border-2 text-2xs font-bold ${STAGE_RING[state]}`}>
          {state === 'done' ? '✓' : n}
        </span>
        <div className="grid">
          <span className="font-bold text-ink">{title}</span>
          <span className="text-2xs text-muted">{when}</span>
        </div>
      </div>
      <div className="grid gap-2 text-2xs text-ink-2">{children}</div>
    </li>
  );
}

// A figure against its threshold: how far it went, in the colour of whether it passes; a limit not to pass, by how near
// the figure came to it.
function Meter({ label, value, max, text, passes, worse = 'over' }: { label: string; value: number | null; max: number; text: string; passes: boolean | null; worse?: 'over' | 'under' }) {
  const share = value === null ? 0 : Math.min(1, value / max);
  const fill = passes === null ? 'bg-rule-strong' : worse === 'under' ? (passes ? 'bg-good' : 'bg-set') : !passes ? 'bg-critical' : share >= NEAR_LIMIT ? 'bg-warning' : 'bg-good';
  return (
    <div className="grid gap-1">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <span className="text-muted">{label}</span>
        <span className="text-ink tabular-nums">{text}</span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-track" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={max} aria-valuenow={value ?? 0}>
        <div className={`h-full rounded-full ${fill}`} style={{ width: `${share * 100}%` }} />
      </div>
    </div>
  );
}

// Where the strategy in force stands on the way to proof, with the engine's thresholds: researched, then played once
// on the holdout, then, past the bar there, proposing trades for the paper account the trader opens from the ticket.
export function ProofBlock({ base, revision, run }: { base: string; revision: string | null; run: LabRun }) {
  const { data: proof } = usePolled<LabProof | null>(`${base}/proof`, SLOW_MS, revision);
  const { data: proposals } = usePolled<LabProposal[]>(`${API.lab}/proposals?limit=${PROPOSALS_ASKED}`, SLOW_MS);
  if (!proof) return null;
  const { record, holdout } = proof;
  const holdoutDay = DAY.format(deskTime(LAB_DEFAULTS.holdoutFrom));
  const played = holdout?.record ?? null;
  const tradesOk = played === null ? null : played.closed >= LAB_DEFAULTS.proposalMinTrades;
  const drawdownOk = played === null ? null : played.maxDrawdownPct <= LAB_DEFAULTS.proposalMaxDrawdownPct;
  const proved = tradesOk === true && drawdownOk === true;
  const failed = holdout?.status === 'done' && !proved;
  const waiting = holdout ? (proposals ?? []).filter((proposal) => proposal.runId === holdout.runId && proposal.status === 'proposed').length : 0;
  return (
    <Block id="lab-proof" title="Towards proof" lead="The way from the version in force to the paper account, with the engine’s thresholds: nothing passes a stage without them.">
      <ol className="grid gap-6 md:grid-cols-3">
        <Stage n={1} title="Research" when={t('Before {day}', { day: holdoutDay })} state={run.holdout || holdout ? 'done' : 'current'}>
          {run.holdout ? (
            <p>This run’s strategy comes from a version written in research, taken as it was.</p>
          ) : (
            <>
              <p>{t('v{version} written on {day}. Since then, in this run:', { version: record.version, day: DAY.format(realTime(run, record.writtenAt)) })}</p>
              <p className="text-figure text-ink tabular-nums">{t('{count} trades', { count: record.closed })}</p>
              <p>{t('closed under this version, drawdown {pct} at worst.', { pct: formatPct(record.maxDrawdownPct, 1) })}</p>
              <p className="text-muted">Hermes takes it to validation when it holds in his backtests and in his trades; the paper account’s thresholds count on the validation only.</p>
            </>
          )}
        </Stage>
        <Stage n={2} title="Out-of-sample validation" when={t('From {day}, once per version, frozen', { day: holdoutDay })} state={!holdout ? (run.holdout ? 'current' : 'pending') : holdout.status === 'done' ? 'played' : 'current'}>
          {!holdout ? (
            <p>{t('Not played. It is played in a run that starts on {day} or later and takes this version without changing it: a period the research never saw.', { day: holdoutDay })}</p>
          ) : (
            <>
              <p>{holdout.self ? 'This run plays it: strategy frozen, no new version, no backtest.' : t('Played by the run “{name}”.', { name: holdout.name })}</p>
              <p className="text-ink">
                {t('Run {status}', { status: RUN_STATUS[holdout.status] })} · <span className={holdout.returnPct >= 0 ? 'text-good-ink' : 'text-critical-ink'}>{formatPct(holdout.returnPct, 1, true)}</span>
                {holdout.benchmarkPct !== null && ` ${t('against {pct} for the benchmark bought and held', { pct: formatPct(holdout.benchmarkPct, 1, true) })}`}
              </p>
              {holdout.status === 'done' && (
                <p>{proved ? 'Paper account thresholds reached: this version moves on to proposals.' : 'Paper account thresholds not reached: this version will propose nothing. The next step goes back through research, with a new version and its own validation.'}</p>
              )}
            </>
          )}
        </Stage>
        <Stage n={3} title="Proposals for the paper account" when={t('At least {min} closed trades, drawdown {pct} at most', { min: LAB_DEFAULTS.proposalMinTrades, pct: formatPct(LAB_DEFAULTS.proposalMaxDrawdownPct, 0) })} state={proved ? 'done' : holdout && !failed ? 'current' : 'pending'}>
          <Meter label="Trades closed in validation" value={played?.closed ?? null} max={LAB_DEFAULTS.proposalMinTrades} text={played ? `${played.closed} / ${LAB_DEFAULTS.proposalMinTrades}` : `${dash} / ${LAB_DEFAULTS.proposalMinTrades}`} passes={tradesOk} worse="under" />
          <Meter label="Drawdown in validation" value={played?.maxDrawdownPct ?? null} max={LAB_DEFAULTS.proposalMaxDrawdownPct} text={played ? t('{pct} of {max} at most', { pct: formatPct(played.maxDrawdownPct, 1), max: formatPct(LAB_DEFAULTS.proposalMaxDrawdownPct, 0) }) : t('{pct} of {max} at most', { pct: dash, max: formatPct(LAB_DEFAULTS.proposalMaxDrawdownPct, 0) })} passes={drawdownOk} />
          {proved ? (
            <p className="text-ink">
              Thresholds met: Hermes proposes trades for your paper account, never an order. You open them from the ticket, with all its guards.{' '}
              {waiting > 0 ? (
                <a href="#lab-proposals" className="text-set underline underline-offset-2">
                  {t('{count} proposals waiting', { count: waiting })}
                </a>
              ) : (
                'No proposal waiting.'
              )}
            </p>
          ) : (
            <p>{failed ? 'Closed to this version: the engine refuses any proposal from a validation below both thresholds.' : holdout ? 'Not yet: the engine refuses any proposal until the validation has passed both thresholds.' : 'Counted on the validation only: not before it is played.'}</p>
          )}
        </Stage>
      </ol>
    </Block>
  );
}
