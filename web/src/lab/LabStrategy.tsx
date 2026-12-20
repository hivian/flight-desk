import type { ReactNode } from 'react';
import { API } from '../../../shared/api.ts';
import { msg, t, translated } from '../../../shared/i18n.ts';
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
const RULE_LABEL: Record<(typeof RULE_FIELDS)[number], string> = translated({
  timeframe: msg('Unité de temps'),
  universe: msg('Univers et filtres'),
  entry: msg('Déclencheur d’entrée'),
  stop: msg('Stop'),
  exit: msg('Sortie ou objectif'),
  size: msg('Taille'),
  invalidation: msg('Ce qui annule le setup'),
});
const RUN_STATUS: Record<LabRunStatus, string> = translated({ ready: msg('prêt'), playing: msg('en lecture'), paused: msg('en pause'), done: msg('terminé'), stuck: msg('bloqué') });

// A strategy version as rules a trader could follow by hand, setup by setup, as Hermes wrote them; a version written
// before they existed sends to its note, never to fields guessed from it.
export function RulesCard({ strategy }: { strategy: LabStrategy }) {
  return (
    <section aria-label={t('Règles de la v{version}', { version: strategy.version })} className="grid content-start gap-3 rounded-control border border-rule border-l-2 border-l-set bg-night/30 p-4">
      <h3 className="text-2xs font-bold tracking-wide text-muted uppercase">{t('Règles · v{version}', { version: strategy.version })}</h3>
      {!strategy.rules || strategy.rules.length === 0 ? (
        <p className="text-2xs text-ink-2">{t('Règles non structurées : voir la note.')}</p>
      ) : (
        strategy.rules.map((rule) => (
          <div key={rule.setup} className="grid gap-1">
            <p className="font-bold text-ink">{rule.setup}</p>
            <dl className="grid gap-0 text-2xs">
              {RULE_FIELDS.map((field) => (
                <div key={field} className="grid grid-cols-1 gap-x-3 border-t border-rule py-1.5 sm:grid-cols-[9.5rem_1fr]">
                  <dt className="text-muted">{RULE_LABEL[field]}</dt>
                  <dd className={rule[field] ? 'text-ink' : 'text-muted'}>{rule[field] ?? `${dash} ${t('non renseigné')}`}</dd>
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
    <Block id="lab-proof" title={t('Vers la preuve')} lead={t('Le chemin de la version en vigueur jusqu’au compte démo, avec les seuils du moteur : rien ne passe une étape sans eux.')}>
      <ol className="grid gap-6 md:grid-cols-3">
        <Stage n={1} title={t('Recherche')} when={t('Avant le {day}', { day: holdoutDay })} state={run.holdout || holdout ? 'done' : 'current'}>
          {run.holdout ? (
            <p>{t('La stratégie de ce run vient d’une version écrite en recherche, reprise telle quelle.')}</p>
          ) : (
            <>
              <p>{t('v{version} écrite le {day}. Depuis, dans ce run :', { version: record.version, day: DAY.format(realTime(run, record.writtenAt)) })}</p>
              <p className="text-figure text-ink tabular-nums">{t('{count} trade', { count: record.closed })}</p>
              <p>{t('clos sous cette version, drawdown {pct} au pire.', { pct: formatPct(record.maxDrawdownPct, 1) })}</p>
              <p className="text-muted">{t('Hermes la passe en validation quand elle tient dans ses backtests et dans ses trades ; les seuils du compte démo se comptent sur la validation seulement.')}</p>
            </>
          )}
        </Stage>
        <Stage n={2} title={t('Validation hors échantillon')} when={t('Dès le {day}, une fois par version, figée', { day: holdoutDay })} state={!holdout ? (run.holdout ? 'current' : 'pending') : holdout.status === 'done' ? 'played' : 'current'}>
          {!holdout ? (
            <p>{t('Pas jouée. Elle se joue dans un run qui commence le {day} ou après et reprend cette version, sans la changer : une période que la recherche n’a jamais vue.', { day: holdoutDay })}</p>
          ) : (
            <>
              <p>{holdout.self ? t('Ce run la joue : stratégie figée, ni nouvelle version ni backtest.') : t('Jouée par le run « {name} ».', { name: holdout.name })}</p>
              <p className="text-ink">
                {t('Run {status}', { status: RUN_STATUS[holdout.status] })} · <span className={holdout.returnPct >= 0 ? 'text-good-ink' : 'text-critical-ink'}>{formatPct(holdout.returnPct, 1, true)}</span>
                {holdout.benchmarkPct !== null && ` ${t('contre {pct} pour la référence achetée et gardée', { pct: formatPct(holdout.benchmarkPct, 1, true) })}`}
              </p>
              {holdout.status === 'done' && (
                <p>{proved ? t('Seuils du compte démo atteints : cette version passe aux propositions.') : t('Seuils du compte démo non atteints : cette version ne proposera rien. La suite repasse par la recherche, avec une nouvelle version et sa propre validation.')}</p>
              )}
            </>
          )}
        </Stage>
        <Stage n={3} title={t('Propositions au compte démo')} when={t('{min} trades clos au moins, drawdown {pct} au plus', { min: LAB_DEFAULTS.proposalMinTrades, pct: formatPct(LAB_DEFAULTS.proposalMaxDrawdownPct, 0) })} state={proved ? 'done' : holdout && !failed ? 'current' : 'pending'}>
          <Meter label={t('Trades clos en validation')} value={played?.closed ?? null} max={LAB_DEFAULTS.proposalMinTrades} text={played ? `${played.closed} / ${LAB_DEFAULTS.proposalMinTrades}` : `${dash} / ${LAB_DEFAULTS.proposalMinTrades}`} passes={tradesOk} worse="under" />
          <Meter label={t('Drawdown en validation')} value={played?.maxDrawdownPct ?? null} max={LAB_DEFAULTS.proposalMaxDrawdownPct} text={played ? t('{pct} sur {max} au plus', { pct: formatPct(played.maxDrawdownPct, 1), max: formatPct(LAB_DEFAULTS.proposalMaxDrawdownPct, 0) }) : t('{pct} sur {max} au plus', { pct: dash, max: formatPct(LAB_DEFAULTS.proposalMaxDrawdownPct, 0) })} passes={drawdownOk} />
          {proved ? (
            <p className="text-ink">
              {t('Seuils atteints : Hermes propose des trades pour ton compte démo, jamais un ordre. Tu les ouvres depuis le ticket, avec tous ses garde-fous.')}{' '}
              {waiting > 0 ? (
                <a href="#lab-proposals" className="text-set underline underline-offset-2">
                  {t('{count} proposition en attente', { count: waiting })}
                </a>
              ) : (
                t('Aucune proposition en attente.')
              )}
            </p>
          ) : (
            <p>{failed ? t('Fermé à cette version : le moteur refuse toute proposition d’une validation sous les deux seuils.') : holdout ? t('Pas encore : le moteur refuse toute proposition tant que la validation n’a pas passé les deux seuils.') : t('Se compte sur la validation seulement : pas avant qu’elle soit jouée.')}</p>
          )}
        </Stage>
      </ol>
    </Block>
  );
}
