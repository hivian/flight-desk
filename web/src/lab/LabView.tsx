import { useState, type FormEvent } from 'react';
import { API } from '../../../shared/api.ts';
import { LEVEL_COPY, LIMIT_COPY, ORDER_TYPE_COPY } from '../../../shared/copy.ts';
import { LAB_CURRENCIES, LAB_DEFAULTS, type HarvestStatus, type LabBacktest, type LabBarSource, type LabEquityPoint, type LabProposal, type LabRun, type LabRunStatus, type LabState, type LabSymbol, type LabTrade } from '../../../shared/lab.ts';
import { BLIND_UNIVERSE, realTime } from '../../../shared/lab-universe.ts';
import { mean, median } from '../../../shared/numbers.ts';
import { accountStats, closedTrades, statsOf } from '../../../shared/performance.ts';
import { LIMIT_KINDS, type Currency, type LimitKind, type Limits } from '../../../shared/schemas.ts';
import { deskDay } from '../../../shared/time.ts';
import { deleteJson, errorText, patchJson, postJson } from '../api.ts';
import { AccountCurve, TradeCurve } from '../analysis/Curves.tsx';
import { Block, dash, Tile } from '../analysis/performance-pieces.tsx';
import { dateFormat, formatPct, formatQty, formatQuote, formatR, LIMIT_FORMAT, SIDE_TAG, signClass } from '../format.ts';
// The shared formatter, never masked: the lab's amounts are simulated.
import { formatMoney } from '../../../shared/format.ts';
import { Money, SimulatedAmounts } from '../Money.tsx';
import { LoadState, ViewHeader } from '../ui.tsx';
import { CompareBlock } from './CompareBlock.tsx';
import { LabChart } from './LabChart.tsx';
import { DAY, LabJournal } from './LabJournal.tsx';
import { usePolled } from './use-lab.ts';
import { closedHolds, sessionCounter, sessionsText, tenths } from './sessions.ts';
import { BLIND_PRICES, shownSymbol, TradesBlock } from './LabTrades.tsx';
import { ProofBlock } from './LabStrategy.tsx';
import { useRemotePrefs } from '../use-remote-prefs.ts';
import { msg, t, translated } from '../../../shared/i18n.ts';
import { DEFAULT_LIMIT_CONFIG } from '../../../shared/risk.ts';


const MOMENT = dateFormat({ day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const FAST_MS = 3000;
const SLOW_MS = 15_000;
// What the lab trades, by the engine's rules (shared/lab.ts, player.ts): said in the form and on every run.
const TIMEFRAME = msg('Unité de temps : la bougie journalière (1D). Hermes décide entre deux séances, et un ordre passé s’exécute au plus tôt à la séance suivante : ni scalp ni intraday.');

const STATUS: Record<LabRunStatus, string> = translated({ ready: msg('Prêt'), playing: msg('En lecture'), paused: msg('En pause'), done: msg('Terminé'), stuck: msg('Bloqué') });
const STATUS_CLASS: Record<LabRunStatus, string> = { ready: 'text-ink-2', playing: 'text-good-ink', paused: 'text-ink-2', done: 'text-ink', stuck: 'text-critical-ink' };

const field = 'field w-full tabular-nums';
const label = 'grid gap-1 text-2xs text-ink-2';
const FAILED_SHOWN = 6;
const PROPOSALS_SHOWN = 20;
// What a turn costs, by default: a rough Opus call with a dozen tool reads, in euros; set in the view, kept with the prefs.
const TURN_COST_DEFAULT = 0.6;
const TURN_COST_KEY = 'desk-lab-turn-cost';
const parseCost = (stored: unknown): number => (typeof stored === 'number' && Number.isFinite(stored) && stored >= 0 ? stored : TURN_COST_DEFAULT);
const localCost = () => {
  try {
    return parseCost(JSON.parse(localStorage.getItem(TURN_COST_KEY) ?? 'null'));
  } catch {
    return TURN_COST_DEFAULT;
  }
};

// A trade Hermes proposes for the paper account: what the trader opens in the ticket.
type ProposalToOpen = Pick<LabProposal, 'symbol' | 'side' | 'orderType' | 'entry' | 'stop' | 'target' | 'thesis' | 'invalidation' | 'setup' | 'runName'>;
// The unit each limit is set in; the trades a day are a count.
const LIMIT_UNIT: Record<LimitKind, () => string> = { TRADE_RISK_PCT: () => '%', POSITION_PCT: () => '%', DAY_LOSS_PCT: () => '%', TRADES_PER_DAY: () => t('trades'), MARGIN_CUSHION_PCT: () => '%' };

// Where the lab's bars come from, as the page names it.
const BAR_SOURCE = translated<Record<LabBarSource, string>>({ ibkr: msg('IBKR (bougies TRADES, ajustées des splits)'), alpaca: msg('Alpaca (toutes les places US, ajustées des splits)'), simulated: msg('simulées (démo)') });
const barSourcesText = (sources: readonly LabBarSource[]) => sources.map((source) => BAR_SOURCE[source]).join(' + ');
// What harvesting again from Alpaca does to the runs, said before it is done. Measured on 21 Dec. 2026 over the 40
// stocks, 2019 to 2026 (docs/OPERATIONS.md).
const REPLACE_WARNING = msg(
  'Remplacer les bougies IBKR par celles d’Alpaca ? Chaque run garde les bougies sur lesquelles il a été créé : ses graphiques, Hermes et la suite d’un run pas fini liront les bougies IBKR, gardées à part ; les runs créés ensuite joueront sur celles d’Alpaca. Clôtures d’Alpaca prises à l’enchère de clôture : les mêmes qu’IBKR à 0,1 % près sauf 12 jours de 2019 à 2026 ; Merck avant le 3 juin 2021 laissé de côté (Alpaca n’ajuste pas la scission d’Organon). Volumes d’Alpaca 1,8 fois ceux d’IBKR en médiane (tout le flux consolidé) : le plancher de liquidité est relevé d’autant sur elles.',
);

// What the lab trades, and how far its bars are harvested: from Alpaca once its keys are set, from the broker otherwise.
function HarvestBlock() {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const { data: status, error, reload } = usePolled<HarvestStatus>(`${API.lab}/harvest`, busy ? FAST_MS : SLOW_MS);
  const running = status?.running ?? false;
  const start = (replace: boolean) => {
    if (replace && !window.confirm(t(REPLACE_WARNING))) return;
    setBusy(true);
    setFailure(null);
    void postJson<HarvestStatus>(`${API.lab}/harvest`, replace ? { replace } : {})
      .then(() => reload(), (cause: unknown) => setFailure(errorText(cause)))
      .finally(() => setBusy(false));
  };
  const alpaca = status?.source === 'alpaca';
  const replaceable = alpaca && status.sources.some((source) => source !== 'alpaca');
  return (
    <Block
      id="lab-harvest"
      title={t('Historique')}
      lead={
        alpaca
          ? t('Les bougies journalières réelles de {count} valeurs américaines depuis {from}, lues une fois chez Alpaca, sans passerelle.', { count: status.total, from: LAB_DEFAULTS.historyFrom })
          : t('Les bougies journalières réelles de {count} valeurs américaines depuis {from}, lues une fois chez IBKR avec la passerelle démo connectée.', { count: status?.total ?? 0, from: LAB_DEFAULTS.historyFrom })
      }
      controls={
        <>
          <button type="button" disabled={busy || running} onClick={() => start(false)} className="btn btn-secondary text-2xs">
            {running ? t('Récolte en cours…') : t('Récolter l’historique')}
          </button>
          {replaceable && (
            <button type="button" disabled={busy || running} onClick={() => start(true)} className="btn btn-secondary text-2xs">
              {t('Récolter à nouveau depuis Alpaca')}
            </button>
          )}
        </>
      }
    >
      {(error ?? failure) && <p className="text-2xs text-critical-ink">{error ?? failure}</p>}
      {status && (
        <p className="text-2xs text-ink-2">
          {t('{done} valeurs sur {total} récoltées.', { done: status.done, total: status.total })}
          {status.sources.length > 0 && ` ${t('Bougies : {source}.', { source: barSourcesText(status.sources) })}`}
          {status.current && ` ${t('En cours : {symbol}.', { symbol: status.current })}`}
          {status.failed.length > 0 && ` ${t('Refusées : {symbols}.', { symbols: status.failed.slice(0, FAILED_SHOWN).map((f) => f.symbol).join(', ') + (status.failed.length > FAILED_SHOWN ? ` (+${status.failed.length - FAILED_SHOWN})` : '') })}`}
        </p>
      )}
    </Block>
  );
}

// A new run: its name, its capital, its first day, its cap of turns, its limits. Folded once a run exists.
function NewRunForm({ onCreated, open, runs }: { onCreated: (run: LabRun) => void; open: boolean; runs: readonly LabRun[] }) {
  const [name, setName] = useState('');
  const [capital, setCapital] = useState(String(LAB_DEFAULTS.capital));
  const [currency, setCurrency] = useState<(typeof LAB_CURRENCIES)[number]>('USD');
  const [endDay, setEndDay] = useState('');
  const [fromRun, setFromRun] = useState('');
  const [maxTurns, setMaxTurns] = useState(String(LAB_DEFAULTS.maxTurns));
  const [startDay, setStartDay] = useState<string>(LAB_DEFAULTS.startDay);
  const [blind, setBlind] = useState(true);
  const [limits, setLimits] = useState<Record<string, string>>(() => Object.fromEntries(LIMIT_KINDS.map((kind) => [kind, String(DEFAULT_LIMIT_CONFIG.limits[kind])])));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const taken = runs.find((run) => run.id === fromRun);
    postJson<LabRun>(`${API.lab}/runs`, {
      name,
      capital: Number(capital),
      baseCurrency: currency,
      maxTurns: Number(maxTurns),
      startDay,
      ...(endDay ? { endDay } : {}),
      blind,
      limits: Object.fromEntries(LIMIT_KINDS.map((kind) => [kind, Number(limits[kind])])),
      ...(taken && taken.strategyVersion > 0 ? { fromRun: { runId: taken.id, version: taken.strategyVersion } } : {}),
    })
      .then((run) => {
        onCreated(run);
        setName('');
      })
      .catch((failure: unknown) => setError(errorText(failure)))
      .finally(() => setBusy(false));
  };
  return (
    <details open={open} className="group rounded-control border border-rule">
      <summary className="cursor-pointer list-none px-4 py-3 font-bold text-ink marker:content-none [&::-webkit-details-marker]:hidden">
        <span aria-hidden="true" className="mr-2 inline-block text-ink-2 transition-transform group-open:rotate-90">▸</span>
        {t('Nouveau run')}
      </summary>
      <form onSubmit={submit} className="grid gap-4 border-t border-rule px-4 pt-4 pb-4">
        <div className="grid gap-3 sm:grid-cols-6">
          <label className={`${label} sm:col-span-2`}>
            {t('Nom')}
            <input required value={name} onChange={(e) => setName(e.target.value)} className={field} />
          </label>
          <label className={label}>
            {t('Capital')}
            <input type="number" min="100" step="100" value={capital} onChange={(e) => setCapital(e.target.value)} className={field} />
          </label>
          <label className={label}>
            {t('Devise')}
            <select value={currency} onChange={(e) => setCurrency(e.target.value as (typeof LAB_CURRENCIES)[number])} className={field}>
              {LAB_CURRENCIES.map((each) => (
                <option key={each} value={each}>
                  {each}
                </option>
              ))}
            </select>
          </label>
          <label className={label}>
            {t('Premier jour')}
            <input type="date" value={startDay} onChange={(e) => setStartDay(e.target.value)} className={field} />
          </label>
          <label className={label}>
            {t('Dernier jour')}
            <input type="date" value={endDay} onChange={(e) => setEndDay(e.target.value)} className={field} />
          </label>
          <label className={label}>
            {t('Plafond de tours')}
            <input type="number" min="1" step="1" value={maxTurns} onChange={(e) => setMaxTurns(e.target.value)} className={field} />
          </label>
          <label className={`${label} sm:col-span-3`}>
            {t('Reprendre la stratégie de')}
            <select value={fromRun} onChange={(e) => setFromRun(e.target.value)} className={field}>
              <option value="">{t('Aucun run : Hermes écrit la sienne au premier tour')}</option>
              {runs
                .filter((run) => run.strategyVersion > 0)
                .map((run) => (
                  <option key={run.id} value={run.id}>
                    {t('{name}, version {version}', { name: run.name, version: run.strategyVersion })}
                  </option>
                ))}
            </select>
          </label>
        </div>
        <label className="flex items-center gap-2 text-2xs text-ink-2">
          <input type="checkbox" checked={blind} onChange={(e) => setBlind(e.target.checked)} />
          {t('Run aveugle : Hermes ne voit ni les noms, ni les prix réels, ni les dates')}
        </label>
        <p className="text-2xs text-muted">{t(TIMEFRAME)}</p>
        <p className="text-2xs text-muted">{t('En dollars, un run sur des valeurs américaines ne subit aucun change ; en euros, le taux est figé à la création. Un dernier jour fait un contre-test : la stratégie reprise joue une période qu’elle n’a pas vue.')}</p>
        <p className="text-2xs text-muted">{t('Avant le {day}, la période de recherche : un run y cherche, ses backtests aussi, et s’arrête à la veille. Dès le {day}, la période de validation : un run y reprend une stratégie, figée, et chaque version ne la joue qu’une fois. Seul un run de validation propose au compte démo.', { day: LAB_DEFAULTS.holdoutFrom })}</p>
        <fieldset className="grid gap-2">
          <legend className="text-2xs font-bold text-muted">{t('Limites du run')}</legend>
          <div className="grid gap-3 sm:grid-cols-5">
            {LIMIT_KINDS.map((kind) => (
              <label key={kind} className={label}>
                <span>
                  {LIMIT_COPY[kind]} <span className="text-muted">({LIMIT_UNIT[kind]()})</span>
                </span>
                <input type="number" min="0" step="0.1" value={limits[kind]} onChange={(e) => setLimits({ ...limits, [kind]: e.target.value })} className={field} />
              </label>
            ))}
          </div>
          <p className="text-2xs text-muted">{t('Les limites sont celles du poste : Hermes ne peut pas les changer, un ordre qui les dépasse est refusé.')}</p>
        </fieldset>
        <div className="flex items-baseline gap-3">
          <button type="submit" disabled={busy} className="btn btn-primary">
            {t('Créer le run')}
          </button>
          {error && <span className="text-2xs text-critical-ink">{error}</span>}
        </div>
      </form>
    </details>
  );
}

const pctOrDash = (value: number | null, signed = false) => (value === null ? dash : formatPct(value, 1, signed));

// The rules Hermes tested on the history up to the clock, the hypothesis written before each, and what they made.
function BacktestsBlock({ base, revision, run }: { base: string; revision: unknown; run: LabRun }) {
  const { data: backtests } = usePolled<LabBacktest[]>(`${base}/backtests?limit=50`, SLOW_MS, revision);
  if (!backtests || backtests.length === 0) return null;
  return (
    <Block id="lab-backtests" title={t('Recherches de Hermes')} lead={t('Chaque règle testée sur toutes les valeurs, de l’historique jusqu’à l’horloge, avec l’hypothèse écrite avant le test. Chaque essai compte : plus il y en a, plus un bon chiffre peut devoir au hasard.')}>
      <div className="overflow-x-auto">
        <table className="w-full text-2xs tabular-nums">
          <thead className="text-left text-muted">
            <tr>
              <th className="py-1 pr-3 font-normal">{t('Règle')}</th>
              <th className="py-1 pr-3 font-normal">{t('Horloge')}</th>
              <th className="py-1 pr-3 text-right font-normal">{t('Trades')}</th>
              <th className="py-1 pr-3 text-right font-normal">{t('Gagnants')}</th>
              <th className="py-1 pr-3 text-right font-normal">{t('Espérance (R)')}</th>
              <th className="py-1 pr-3 text-right font-normal">PF</th>
              <th className="py-1 pr-3 text-right font-normal">{t('Rendement')}</th>
              <th className="py-1 pr-3 text-right font-normal">{t('Drawdown')}</th>
              <th className="py-1 pr-3 text-right font-normal">{t('Référence')}</th>
              <th className="py-1 text-right font-normal">Alpha</th>
            </tr>
          </thead>
          <tbody>
            {backtests.map(({ id, name, clock, spec, result }) => (
              <tr key={id} title={typeof spec.hypothesis === 'string' ? spec.hypothesis : undefined} className="border-t border-rule">
                <td className="py-1 pr-3 font-bold text-ink">{name}</td>
                <td className="py-1 pr-3">{DAY.format(realTime(run, clock))}</td>
                <td className="py-1 pr-3 text-right">{result.trades}</td>
                <td className="py-1 pr-3 text-right">{pctOrDash(result.winRate)}</td>
                <td className={`py-1 pr-3 text-right ${signClass(result.expectancyR)}`}>{result.expectancyR === null ? dash : formatR(result.expectancyR, true)}</td>
                <td className="py-1 pr-3 text-right">{result.profitFactor === null ? dash : result.profitFactor.toFixed(2)}</td>
                <td className={`py-1 pr-3 text-right ${signClass(result.returnPct)}`}>{formatPct(result.returnPct, 1, true)}</td>
                <td className="py-1 pr-3 text-right">{formatPct(result.maxDrawdownPct, 1)}</td>
                <td className="py-1 pr-3 text-right">{pctOrDash(result.benchmarkReturnPct, true)}</td>
                <td className={`py-1 text-right ${signClass(result.alphaPct)}`}>{pctOrDash(result.alphaPct, true)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Block>
  );
}

const equityDays = (run: LabRun, points: readonly LabEquityPoint[]) => points.map((p) => ({ day: deskDay(realTime(run, p.time)), nav: p.nav, flows: 0, other: 0 }));

// One run: its controls, its figures, its curves, Hermes' chart, trades, strategy, notes and turns.
function RunPage({ id, onDeleted }: { id: string; onDeleted: () => void }) {
  const base = `${API.lab}/runs/${encodeURIComponent(id)}`;
  const [acting, setActing] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const { data: state, error, reload } = usePolled<LabState>(base, acting ? FAST_MS : SLOW_MS);
  const playing = state?.run.status === 'playing';
  const { data: live } = usePolled<LabState>(playing ? base : null, FAST_MS);
  const shown = live ?? state;
  const revision = shown ? `${shown.run.turns}:${shown.run.clock}:${shown.run.strategyVersion}` : null;
  const { data: trades } = usePolled<LabTrade[]>(`${base}/trades`, SLOW_MS, revision);
  const { data: equity } = usePolled<LabEquityPoint[]>(`${base}/equity`, SLOW_MS, revision);
  const { data: symbols } = usePolled<LabSymbol[]>(`${API.lab}/symbols`, 60_000);
  const [picked, setPicked] = useState<string | null>(null);
  const [maxTurns, setMaxTurns] = useState<string | null>(null);
  const [turnCost, setTurnCost] = useRemotePrefs<number>('lab-turn-cost', TURN_COST_KEY, localCost, parseCost);

  if (!shown) return <LoadState error={error} waiting={t('Chargement du run…')} />;
  const { run, positions, orders, events, reviewDue } = shown;
  const baseCurrency: Currency = run.baseCurrency;
  const act = (action: 'play' | 'pause' | 'step') => {
    setActing(true);
    setFailure(null);
    postJson<LabRun>(`${base}/${action}`, {})
      .then(() => reload())
      .catch((f: unknown) => setFailure(errorText(f)))
      .finally(() => setActing(false));
  };
  const saveCap = () => {
    if (maxTurns === null) return;
    patchJson<LabRun>(base, { maxTurns: Number(maxTurns) })
      .then(() => {
        setMaxTurns(null);
        reload();
      })
      .catch((f: unknown) => setFailure(errorText(f)));
  };
  const remove = () => {
    if (!window.confirm(t('Supprimer le run « {name} » et tout son registre ?', { name: run.name }))) return;
    deleteJson(base).then(onDeleted, (f: unknown) => setFailure(errorText(f)));
  };
  // On the real calendar, for the curve's dates; the sessions below count the run's own bar times.
  const closed = closedTrades((trades ?? []).map((trade) => ({ ...trade, openedAt: realTime(run, trade.openedAt), closedAt: trade.closedAt === null ? null : realTime(run, trade.closedAt) })));
  const stats = statsOf(closed);
  const account = equity && equity.length >= 2 ? accountStats(equityDays(run, equity), null) : null;
  const sessions = sessionCounter(equity ?? []);
  const holds = closedHolds(trades ?? [], sessions);
  const meanHeld = holds && mean(holds);
  const stepped = sessions(run.startTime, run.clock);
  const perTurn = run.turns > 0 && stepped !== null ? tenths(stepped / run.turns) : null;
  const returnPct = (run.nav / run.capital - 1) * 100;
  const harvested = (symbols ?? []).filter((s) => s.bars > 0).map((s) => s.symbol);
  // A blind run trades the aliases of the stocks harvested.
  const tradable = run.blind ? BLIND_UNIVERSE.filter((item) => harvested.includes(item.source)).map((item) => item.symbol) : harvested;
  const candidates = [...new Set([...positions.map((p) => p.symbol), ...(trades ?? []).map((tr) => tr.symbol), ...tradable])];
  const benchmarkPct = run.benchmarkNav == null ? null : (run.benchmarkNav / run.capital - 1) * 100;
  const symbol = picked ?? candidates[0] ?? null;
  const limits: Limits = run.limits.limits;
  // At its cap a run plays no turn: Lire and Un tour wait for the cap to be raised, right where it is said.
  const capped = run.status !== 'done' && run.turns >= run.maxTurns;

  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-3 border-b border-rule pb-4">
        <h2 className="text-base font-bold text-ink">{run.name}</h2>
        <span className={`text-2xs font-bold ${STATUS_CLASS[run.status]}`}>{STATUS[run.status]}</span>
        <span className="text-2xs text-ink-2">
          {run.holdout ? t('Validation hors échantillon, stratégie figée') : t('Recherche')}
          {run.blind && ` · ${t('aveugle')}`}
        </span>
        <span className="text-2xs text-ink-2">{t('Horloge au {day}, tour {n} sur {max}.', { day: DAY.format(realTime(run, run.clock)), n: run.turns, max: run.maxTurns })}</span>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <button type="button" disabled={acting || run.status === 'done' || playing || capped} onClick={() => act('play')} className="btn btn-primary text-2xs">
            {t('Lire')}
          </button>
          <button type="button" disabled={acting || run.status === 'done' || playing || capped} onClick={() => act('step')} className="btn btn-secondary text-2xs">
            {t('Un tour')}
          </button>
          <button type="button" disabled={acting || !playing} onClick={() => act('pause')} className="btn btn-secondary text-2xs">
            {t('Pause')}
          </button>
          {/* Apart from the run's controls, and in red: it takes the run and its whole ledger away. */}
          <button type="button" onClick={remove} className="btn btn-secondary ml-4 border-critical text-2xs text-critical-ink hover:bg-critical hover:text-on-critical">
            {t('Supprimer')}
          </button>
        </div>
      </div>
      <p className="text-2xs text-ink-2">
        {t(TIMEFRAME)} {t('Bougies jouées : {source}.', { source: BAR_SOURCE[run.barSource] })}
        {!run.companyEvents && ` ${t('Sans dividendes ni blocage avant les résultats : run créé avant leur récolte.')}`}
        {perTurn !== null && <span title={t('Les séances passées du départ du run à l’horloge, une par bougie du run, divisées par les tours joués.')}>{` ${t('En moyenne, {count} séance par tour.', { count: perTurn })}`}</span>}
      </p>
      {(run.notice || failure) && !capped && <p role="status" className={`text-2xs ${run.status === 'stuck' || failure ? 'text-critical-ink' : 'text-ink-2'}`}>{failure ?? run.notice}</p>}
      {capped && (
        <div role="status" className="flex flex-wrap items-center gap-2 text-2xs text-warning">
          <span>{failure ?? t('Plafond de {count} tours atteint : relève-le pour continuer.', { count: run.maxTurns })}</span>
          <label className="flex items-center gap-2 text-ink-2">
            {t('Plafond de tours')}
            <input type="number" min={run.turns + 1} step="1" value={maxTurns ?? String(run.maxTurns)} onChange={(e) => setMaxTurns(e.target.value)} className="field w-20 px-2 py-1 text-2xs tabular-nums" />
          </label>
          <button type="button" disabled={maxTurns === null || Number(maxTurns) <= run.turns} onClick={saveCap} className="btn btn-secondary text-2xs">
            {t('Relever le plafond')}
          </button>
        </div>
      )}
      {reviewDue && <p role="status" className="text-2xs text-warning">{t('Revue exigée : Hermes doit relire ses statistiques et écrire une revue (ou une nouvelle version) avant tout nouvel ordre.')}</p>}
      {run.endTime !== null && <p className="text-2xs text-ink-2">{t('Dernier jour du run : {day}.', { day: DAY.format(realTime(run, run.endTime)) })}</p>}
      {run.blind && <p className="text-2xs text-ink-2">{t('Run aveugle : la page montre les vraies dates, et la vraie valeur entre parenthèses, pour toi seul ; Hermes voit des alias et des dates décalées de 56 ans. Les prix restent ceux du run, ramenés à 100 au départ : pas les cours réels.')}</p>}
      {run.turnOpenedAt !== null && <p className="text-2xs text-ink-2">{t('Tour en cours chez Hermes depuis {at}.', { at: MOMENT.format(run.turnOpenedAt) })}</p>}

      <Block id="lab-figures" title={t('Le compte du labo')} lead={t('Capital de départ, valeur au jour de l’horloge, et les trades clôturés mesurés comme dans Performance.')}>
        <div className="grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-4">
          <Tile label={t('Valeur du compte')} value={<Money value={run.nav} currency={baseCurrency} />} hint={t('{capital} au départ, {pct}', { capital: formatMoney(run.capital, baseCurrency), pct: formatPct(returnPct, 1, true) })} />
          {benchmarkPct !== null && (
            <Tile label={t('{symbol} acheté et gardé', { symbol: run.benchmark })} value={<Money value={run.benchmarkNav!} currency={baseCurrency} />} hint={t('{pct}, écart du run {gap} (hors dividendes)', { pct: formatPct(benchmarkPct, 1, true), gap: formatPct(returnPct - benchmarkPct, 1, true) })} />
          )}
          <Tile label={t('Liquidités')} value={<Money value={run.cash} currency={baseCurrency} />} hint={t('{count} position', { count: positions.length })} />
          <Tile label={t('Drawdown max')} value={account ? formatPct(account.maxDrawdown * 100, 1) : dash} hint={t('du plus haut de la valeur')} />
          <Tile label={t('Trades clôturés')} value={String(stats.trades)} hint={stats.winRate === null ? dash : t('{pct} gagnants', { pct: formatPct(stats.winRate * 100, 0) })} />
          <Tile label={t('Résultat net')} value={<Money value={stats.pnl} currency={baseCurrency} signed />} hint={t('{fees} de commissions', { fees: formatMoney(stats.commissions, baseCurrency) })} />
          <Tile label={t('Espérance (R)')} value={stats.expectancyR === null ? dash : formatR(stats.expectancyR, true)} hint={t('sur {count} trade avec R', { count: stats.withR })} />
          <Tile label={t('Profit factor')} value={stats.profitFactor === null ? dash : stats.profitFactor.toFixed(2)} hint={t('gains sur pertes')} />
          <Tile label={t('Durée moyenne d’un trade')} value={sessionsText(meanHeld == null ? null : tenths(meanHeld))} hint={holds && holds.length > 0 ? t('médiane {median}, de la bougie d’entrée à celle de sortie', { median: median(holds) }) : dash} />
          <Tile label={t('Stratégie')} value={run.strategyVersion === 0 ? dash : `v${run.strategyVersion}`} hint={t('{count} tour joué', { count: run.turns })} />
        </div>
        <div className="grid gap-6 lg:grid-cols-2">
          {account && (
            <section className="grid gap-2">
              <h3 className="text-2xs font-bold text-muted">{t('Valeur du compte, bougie par bougie')}</h3>
              <AccountCurve stats={account} currency={baseCurrency} count={t('{count} séance', { count: account.days.length })} />
            </section>
          )}
          {closed.length > 0 && (
            <section className="grid gap-2">
              <h3 className="text-2xs font-bold text-muted">{t('Résultat cumulé en R, trade après trade')}</h3>
              <TradeCurve points={stats.curve} unit="r" currency={baseCurrency} />
            </section>
          )}
        </div>
      </Block>

      <Block
        id="lab-chart"
        title={t('Le graphique de Hermes')}
        lead={t('Les bougies jusqu’à l’horloge, ses tracés, et chaque exécution en flèche au prix : achat à gauche de la bougie, vente à droite.')}
        controls={
          symbol && (
            <label className="flex items-center gap-2 text-2xs text-ink-2">
              {t('Valeur')}
              <select value={symbol} onChange={(e) => setPicked(e.target.value)} className="field px-2 py-1 text-2xs">
                {candidates.map((s) => (
                  <option key={s} value={s}>
                    {shownSymbol(s)}
                  </option>
                ))}
              </select>
            </label>
          )
        }
      >
        {symbol ? <LabChart run={run} symbol={symbol} trades={trades ?? []} /> : <p className="text-ink-2">{t('Récolte l’historique pour voir un graphique.')}</p>}
        {symbol && run.blind && <p className="text-2xs text-muted">{`${t(BLIND_PRICES)} ${t('Le graphique, ses tracés, et les positions et ordres ci-dessous sont dans ces prix.')}`}</p>}
        {(positions.length > 0 || orders.length > 0) && (
          <div className="grid gap-1 text-2xs text-ink-2">
            {positions.map((p) => (
              <p key={p.symbol}>
                {t('Position {symbol} : {qty} à {cost}, dernier {last}.', { symbol: shownSymbol(p.symbol), qty: formatQty(p.qty), cost: formatQuote(p.avgCost), last: Number.isFinite(p.marketPrice) ? formatQuote(p.marketPrice) : dash })}
              </p>
            ))}
            {orders.map((o) => (
              <p key={o.id}>
                {t('Ordre {role} {symbol} : {type} {qty} à {price}.', { role: t(LEVEL_COPY[o.role].label).toLowerCase(), symbol: shownSymbol(o.symbol), type: t(ORDER_TYPE_COPY[o.orderType].word), qty: formatQty(o.qty), price: o.price === null ? t('au marché') : formatQuote(o.price) })}
              </p>
            ))}
          </div>
        )}
        {events.length > 0 && (
          <ul className="grid gap-0.5 text-2xs text-ink-2">
            {events.map((e, i) => (
              <li key={i}>
                {t('{label} :', { label: DAY.format(realTime(run, e.at)) })} {e.text}
              </li>
            ))}
          </ul>
        )}
      </Block>

      <TradesBlock run={run} trades={trades} sessions={sessions} />

      <ProofBlock base={base} revision={revision} run={run} />

      <BacktestsBlock base={base} revision={revision} run={run} />

      <LabJournal
        base={base}
        revision={revision}
        run={run}
        sessions={sessions}
        turnCost={turnCost}
        limits={LIMIT_KINDS.map((kind) => `${LIMIT_COPY[kind]} ${LIMIT_FORMAT[kind](limits[kind])}`).join(' · ')}
        controls={
          <div className="flex flex-wrap items-center gap-3 text-2xs text-ink-2">
            <label className="flex items-center gap-2">
              {t('Plafond de tours')}
              <input type="number" min="1" step="1" value={maxTurns ?? String(run.maxTurns)} onChange={(e) => setMaxTurns(e.target.value)} className="field w-20 px-2 py-1 text-2xs tabular-nums" />
              <button type="button" disabled={maxTurns === null} onClick={saveCap} className="btn btn-secondary text-2xs">
                {t('Enregistrer')}
              </button>
            </label>
            <label className="flex items-center gap-2">
              {t('Coût d’un tour (€)')}
              <input type="number" min="0" step="0.05" value={turnCost} onChange={(e) => setTurnCost(parseCost(Number(e.target.value)))} className="field w-20 px-2 py-1 text-2xs tabular-nums" />
            </label>
          </div>
        }
      />
    </div>
  );
}

// Hermes' trade proposals for the paper account, from a strategy the lab proved: opened in the ticket by the trader, who
// confirms or not as for any order, or dismissed.
function ProposalsBlock({ onOpen }: { onOpen: (proposal: ProposalToOpen) => void }) {
  const { data: proposals, reload } = usePolled<LabProposal[]>(`${API.lab}/proposals?limit=${PROPOSALS_SHOWN}`, SLOW_MS);
  const waiting = (proposals ?? []).filter((p) => p.status === 'proposed');
  if (waiting.length === 0) return null;
  const settle = (proposal: LabProposal, status: 'opened' | 'dismissed') => patchJson(`${API.lab}/proposals/${encodeURIComponent(proposal.id)}`, { status }).then(() => reload(), () => undefined);
  return (
    <Block id="lab-proposals" title={t('Propositions pour le compte démo')} lead={t('Hermes les tire d’une stratégie éprouvée au labo ({count} trades clos au moins, drawdown contenu). Rien ne part sans toi : la proposition s’ouvre dans le ticket, avec tous ses garde-fous.', { count: LAB_DEFAULTS.proposalMinTrades })}>
      <ol className="grid gap-3">
        {waiting.map((proposal) => (
          <li key={proposal.id} className="grid gap-1.5 border-l-2 border-rule-strong pl-4">
            <p className="text-2xs text-muted">
              {MOMENT.format(proposal.at)} · {t('run « {name} »', { name: proposal.runName })} · {proposal.setup}
            </p>
            <p className="text-ink">
              <span className="font-bold">{proposal.symbol}</span> {SIDE_TAG[proposal.side]} · {t(ORDER_TYPE_COPY[proposal.orderType].word)}
              {proposal.entry !== null && ` ${formatQuote(proposal.entry)}`} · {t('stop')} {formatQuote(proposal.stop)} · {t('objectif')} {formatQuote(proposal.target)} · {t('risque {pct} %', { pct: proposal.riskPct })}
            </p>
            <p className="max-w-prose text-2xs text-ink-2">{proposal.thesis}</p>
            <p className="max-w-prose text-2xs text-muted">{t('Invalidation : {text}', { text: proposal.invalidation })}</p>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => {
                  onOpen(proposal);
                  void settle(proposal, 'opened');
                }}
                className="btn btn-primary text-2xs"
              >
                {t('Ouvrir dans le ticket')}
              </button>
              <button type="button" onClick={() => void settle(proposal, 'dismissed')} className="btn btn-secondary text-2xs">
                {t('Écarter')}
              </button>
            </div>
          </li>
        ))}
      </ol>
    </Block>
  );
}

// The lab: Hermes trades alone on the real daily history, on a ledger of its own, within the desk's limits. The trader
// harvests the bars once, creates a run, and watches it play, pause or step one turn at a time.
export function LabView({ onProposal }: { onProposal: (proposal: ProposalToOpen) => void }) {
  const { data: runs, error, reload } = usePolled<LabRun[]>(`${API.lab}/runs`, SLOW_MS);
  const [selected, setSelected] = useState<string | null>(null);
  const current = runs?.find((run) => run.id === selected) ?? runs?.[0] ?? null;
  // The lab's money is a simulation: shown in full whatever the incognito mode.
  return (
    <SimulatedAmounts>
      <div className="relative min-h-0 overflow-auto px-4 pt-5 pb-6 desk:px-8">
        <div className="mx-auto max-w-5xl">
          <ViewHeader title={t('Labo')}>{t('Hermes trade seul sur l’historique réel, dans tes limites, sans jamais toucher ton courtier.')}</ViewHeader>
          <HarvestBlock />
          <Block id="lab-runs" title={t('Les runs')} lead={t('Chaque run part de son capital, à sa date, sous ses limites ; un tour est un appel à Hermes.')}>
            {error && <p className="text-2xs text-critical-ink">{error}</p>}
            {runs && runs.length > 0 && (
              <div role="radiogroup" aria-label={t('Run')} className="flex flex-wrap gap-2">
                {runs.map((run) => (
                  <button
                    key={run.id}
                    type="button"
                    role="radio"
                    aria-checked={current?.id === run.id}
                    onClick={() => setSelected(run.id)}
                    className={`touch rounded-control border px-3 py-1.5 text-left text-2xs ${current?.id === run.id ? 'border-set bg-raised text-ink' : 'border-rule text-ink-2 hover:border-set'}`}
                  >
                    <span className="font-bold">{run.name}</span> · {STATUS[run.status]} · {DAY.format(realTime(run, run.clock))} · <Money value={run.nav} currency={run.baseCurrency} />
                  </button>
                ))}
              </div>
            )}
            <NewRunForm
              open={!runs || runs.length === 0}
              runs={runs ?? []}
              onCreated={(run) => {
                setSelected(run.id);
                reload();
              }}
            />
          </Block>
          <ProposalsBlock onOpen={onProposal} />
          {runs && runs.length > 1 && <CompareBlock runs={runs} />}
          {current && (
            <RunPage
              key={current.id}
              id={current.id}
              onDeleted={() => {
                setSelected(null);
                reload();
              }}
            />
          )}
        </div>
      </div>
    </SimulatedAmounts>
  );
}
