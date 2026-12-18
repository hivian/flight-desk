import { randomUUID } from 'node:crypto';
import { LEVEL_COPY } from '../../../shared/copy.ts';
import { t } from '../../../shared/i18n.ts';
import { LAB_DEFAULTS, type LabCurrency, type LabEvent, type LabOrder, type LabRun, type LabRunInput, type LabState, type Wake } from '../../../shared/lab.ts';
import type { Currency, TradeSummary } from '../../../shared/schemas.ts';
import { DAY_MS, MINUTE_MS, parisDay, parisTime } from '../../../shared/time.ts';
import { matchTrades } from '../trades/match-trades.ts';
import { tradeSummaries } from '../trades/trade-summaries.ts';
import { DEFAULT_LIMIT_CONFIG, DEFAULT_TICK } from '../../../shared/risk.ts';
import { benchmarkOf } from '../../../shared/lab-universe.ts';
import { BLIND_SHIFT_MS, buildBlind, eraOf } from './blind.ts';
import { commissionOf, fillsOnBar, navOf, settle } from './ledger.ts';
import type { LabStore, StoredRun } from './lab-store.ts';

export type Player = ReturnType<typeof createPlayer>;

type Deps = {
  store: LabStore;
  now: () => number;
  // Posts a turn to Hermes' trader route; rejects when there is no route or Hermes refuses the call.
  notify: (message: string, key: string) => Promise<void>;
  log: (line: string) => void;
  turnTimeoutMs?: number;
};

type EndTurnResult = { kind: 'refused'; reason: string } | { kind: 'ok'; clock: number; events: LabEvent[]; status: LabRun['status'] };
type RunInput = Required<Pick<LabRunInput, 'name' | 'capital' | 'maxTurns' | 'startDay' | 'baseCurrency'>> & Pick<LabRunInput, 'limits' | 'endDay' | 'fromRun' | 'blind'>;
// Why a review is due, or null: the trades closed under the version, or the NAV's fall since it.
type ReviewDue = { reason: 'trades' | 'drawdown'; since: number } | null;

// Where the holdout starts in a run's time: the blind runs' dates are moved on.
export const holdoutTime = (blind: boolean): number => parisTime(LAB_DEFAULTS.holdoutFrom) + (blind ? BLIND_SHIFT_MS : 0);

// The rates to the run's base currency, from the account's rates to the euro.
export function ratesFor(base: LabCurrency, toEur: Record<Currency, number>): Record<Currency, number> {
  if (base === 'EUR') return toEur;
  const usd = toEur.USD > 0 ? toEur.USD : 1;
  return { EUR: 1 / usd, USD: 1, HKD: toEur.HKD / usd };
}

// The lab's clock: one run at a time steps through the daily bars, fills what Hermes placed, and wakes Hermes when it
// asked to be. Nothing here reaches a broker.
export function createPlayer({ store, now, notify, log, turnTimeoutMs = LAB_DEFAULTS.turnTimeoutMs }: Deps) {
  const timers = new Map<string, NodeJS.Timeout>();
  // The runs told to make one turn then pause.
  const stepping = new Set<string>();

  const lastClose = (symbol: string, clock: number) => store.bars.lastClose(symbol, clock);
  const navAt = (run: StoredRun) => navOf(run.cash, store.positions.of(run.id), (symbol) => lastClose(symbol, run.clock), run.fxToBase);
  // The capital put in the benchmark at the start, held to the clock; null before its bars are harvested.
  const benchmarkNavAt = (run: StoredRun): number | null => {
    const benchmark = benchmarkOf(run.blind);
    const start = lastClose(benchmark, run.startTime);
    const now = lastClose(benchmark, run.clock);
    return start && now ? (run.capital * now) / start : null;
  };
  const withNav = (run: StoredRun): LabRun => ({ ...run, nav: navAt(run), holdout: run.startTime >= holdoutTime(run.blind), benchmark: benchmarkOf(run.blind), benchmarkNav: benchmarkNavAt(run) });

  // The stop an entry was placed with. Kept in its decision since 12 Dec. 2026; before, found back from the risk the guard
  // measured then (percent of the NAV at the clock, for its shares, from its price or the last close at the market):
  // the stop leg itself may have moved since, a stop raised to the entry would put the risk at nothing and the R past
  // any measure.
  function plannedStop(runId: string, entry: LabOrder, fxToBase: Record<Currency, number>): number | null {
    if (entry.decision?.stop !== undefined) return entry.decision.stop;
    const measured = entry.decision?.checks.find((check) => check.kind === 'TRADE_RISK_PCT')?.measured;
    const nav = store.equity.navAt(runId, entry.placedAt);
    const from = entry.price ?? lastClose(entry.symbol, entry.placedAt);
    const fx = fxToBase[entry.currency];
    if (measured === undefined || !(measured > 0) || nav === null || from === null || !(fx > 0) || !(entry.qty > 0)) return null;
    const perShare = ((measured / 100) * nav) / (entry.qty * fx);
    return entry.side === 'LONG' ? from - perShare : from + perShare;
  }

  // The run's trades, rebuilt from its fills as the desk's are from the broker's; each carries the decision of its
  // entry (thesis, invalidation, stop and target), its R against the stop it was placed with.
  function trades(runId: string): TradeSummary[] {
    const held = Object.fromEntries(store.positions.of(runId).map((p) => [p.symbol, p.qty]));
    const matched = matchTrades(store.fills.of(runId), held);
    const fxToBase = store.runs.get(runId)?.fxToBase;
    return tradeSummaries(matched, {
      orderOf: (bracket) => {
        const legs = store.orders.bracket(runId, bracket);
        const entry = legs.find((leg) => leg.role === 'entry');
        const stop = entry && fxToBase ? (plannedStop(runId, entry, fxToBase) ?? legs.find((leg) => leg.role === 'stop')?.price) : undefined;
        const target = entry?.decision?.target ?? legs.find((leg) => leg.role === 'target')?.price;
        if (!entry || stop == null || target == null) return undefined;
        const decision = entry.decision ? { thesis: entry.decision.thesis, invalidation: entry.decision.invalidation } : {};
        return { decision, stop, target };
      },
      reviewOf: () => undefined,
    });
  }

  // A review is due once LAB_DEFAULTS.reviewEveryTrades trades closed under the strategy version in force, or the NAV
  // fell LAB_DEFAULTS.reviewOnDrawdownPct from its peak since the version; it is paid by a review note, or a new
  // version, written at or after the moment it became due.
  function reviewDue(runId: string): ReviewDue {
    const version = store.strategy.latest(runId);
    if (!version) return null;
    const closed = trades(runId)
      .filter((trade) => trade.closedAt !== null && trade.closedAt > version.writtenAt)
      .toSorted((a, b) => a.closedAt! - b.closedAt!);
    let due: ReviewDue = null;
    const nth = closed[LAB_DEFAULTS.reviewEveryTrades - 1];
    if (nth) due = { reason: 'trades', since: nth.closedAt! };
    let peak = 0;
    for (const point of store.equity.of(runId)) {
      if (point.time < version.writtenAt) continue;
      peak = Math.max(peak, point.nav);
      if (peak > 0 && 1 - point.nav / peak >= LAB_DEFAULTS.reviewOnDrawdownPct / 100 && (due === null || point.time < due.since)) {
        due = { reason: 'drawdown', since: point.time };
        break;
      }
    }
    if (!due) return null;
    const reviewed = store.notes.latestOfKind(runId, 'review');
    return reviewed !== null && reviewed >= due.since ? null : due;
  }

  function state(runId: string): LabState | null {
    const run = store.runs.get(runId);
    if (!run) return null;
    const turn = store.turns.latest(runId);
    // The events Hermes opens its turn on: the ones the clock ran through after the last ended turn.
    const ended = turn && turn.endedAt !== null ? turn : (store.turns.of(runId, 2).find((candidate) => candidate.endedAt !== null) ?? null);
    return {
      run: withNav(run),
      positions: store.positions.of(runId).map((p) => ({ ...p, marketPrice: lastClose(p.symbol, run.clock) ?? Number.NaN })),
      orders: store.orders.working(runId),
      events: ended?.events ?? [],
      strategy: store.strategy.latest(runId),
      turn,
      reviewDue: reviewDue(runId) !== null,
    };
  }

  // The research period and the holdout: a research run stops at the holdout's eve whatever its last day; a holdout run
  // takes a strategy written elsewhere, frozen, and each version plays the holdout once. The version is traced to the
  // run that wrote it, so a copy of it cannot play the holdout again.
  function createRun(input: RunInput, toEur: Record<Currency, number>): LabRun {
    const blind = input.blind ?? false;
    if (blind) buildBlind(store);
    const shift = blind ? BLIND_SHIFT_MS : 0;
    const startTime = parisTime(input.startDay) + shift;
    const clock = store.bars.timeAtOrBefore(eraOf(blind), startTime);
    if (clock === null) throw new Error(t('Aucune bougie avant le {day} : récolte l’historique d’abord.', { day: input.startDay }));
    const taken = input.fromRun ? store.strategy.all(input.fromRun.runId).find((s) => s.version === input.fromRun!.version) : null;
    if (input.fromRun && !taken) throw new Error(t('Stratégie introuvable : run {id}, version {version}.', { id: input.fromRun.runId, version: input.fromRun.version }));
    // A copy's first version is the one it copied: traced back to its author. A version the copy wrote itself is its own.
    const copied = input.fromRun?.version === 1 ? store.runs.get(input.fromRun.runId)?.source : null;
    const source = input.fromRun ? (copied ?? { runId: input.fromRun.runId, version: input.fromRun.version }) : null;
    const holdoutAt = holdoutTime(blind);
    const holdout = startTime >= holdoutAt;
    if (holdout && !source) throw new Error(t('La période de validation (dès le {day}) se joue avec une stratégie écrite sur la période de recherche : reprends-en une.', { day: LAB_DEFAULTS.holdoutFrom }));
    if (holdout && source && store.runs.all().some((run) => run.source?.runId === source.runId && run.source.version === source.version && run.startTime >= holdoutTime(run.blind))) {
      throw new Error(t('Cette version de stratégie a déjà joué la période de validation : une seule fois par version.'));
    }
    const askedEnd = input.endDay ? parisTime(input.endDay) + shift : null;
    const run: StoredRun = {
      id: randomUUID(),
      name: input.name,
      createdAt: now(),
      capital: input.capital,
      baseCurrency: input.baseCurrency,
      // ponytail: the rates fixed at the run's creation; daily rates from the harvested history if the gap matters. A
      // run in dollars on US stocks has no gap.
      fxToBase: ratesFor(input.baseCurrency, toEur),
      startTime,
      endTime: holdout ? askedEnd : Math.min(askedEnd ?? Number.POSITIVE_INFINITY, holdoutAt - 1),
      clock,
      status: 'ready',
      turns: 0,
      maxTurns: input.maxTurns,
      limits: input.limits ? { ...DEFAULT_LIMIT_CONFIG, limits: input.limits } : DEFAULT_LIMIT_CONFIG,
      strategyVersion: taken ? 1 : 0,
      cash: input.capital,
      turnOpenedAt: null,
      notice: null,
      blind,
      source,
    };
    store.runs.create(run);
    store.equity.record(run.id, { time: clock, nav: input.capital, cash: input.capital });
    if (taken) {
      const from = store.runs.get(input.fromRun!.runId);
      store.strategy.write(run.id, { version: 1, writtenAt: clock, body: taken.body, reason: t('Reprise de la stratégie v{version} du run « {name} », pour un contre-test sur une autre période.', { version: taken.version, name: from?.name ?? input.fromRun!.runId }) });
    }
    return withNav(run);
  }

  const levelLabel = (role: 'entry' | 'stop' | 'target') => t(LEVEL_COPY[role].label);

  // The clock run forward from the run's, bar by bar, until Hermes' wake condition is met, the history or the run's
  // last day ends it, or the cap of bars per wake. Every fill, cancellation, dividend and level crossed is written and
  // told back.
  function advance(run: StoredRun, wake: Wake): { clock: number; events: LabEvent[]; done: boolean } {
    let clock = run.clock;
    let cash = run.cash;
    const events: LabEvent[] = [];
    const positions = new Map(store.positions.of(run.id).map((p) => [p.symbol, p]));
    let working = store.orders.working(run.id);
    const levels = wake.levels ?? [];
    const previousClose = new Map<string, number>(levels.map((level) => [level.symbol, lastClose(level.symbol, clock) ?? Number.NaN]));
    let bars = 0;
    let filled = false;
    let levelHit = false;
    const stopHere = () => (wake.bars !== undefined && bars >= wake.bars) || (wake.onFill === true && filled) || levelHit;
    const finish = (text: string) => {
      events.push({ at: clock, kind: 'end', symbol: null, text });
      store.runs.update(run.id, { clock, cash });
      return { clock, events, done: true };
    };
    while (true) {
      const next = store.bars.nextTime(eraOf(run.blind), clock);
      if (next === null) return finish(t('Fin de l’historique : la simulation est terminée.'));
      if (run.endTime !== null && next > run.endTime) return finish(t('Dernier jour du run atteint : la simulation est terminée.'));
      clock = next;
      bars++;
      const symbols = new Set([...working.map((o) => o.symbol), ...positions.keys(), ...levels.map((level) => level.symbol)]);
      for (const symbol of symbols) {
        const bar = store.bars.at(symbol, clock);
        if (!bar) continue;
        const mine = working.filter((o) => o.symbol === symbol);
        if (mine.length > 0) {
          const outcome = fillsOnBar(mine, bar, store.symbols.get(symbol)?.minTick ?? DEFAULT_TICK);
          for (const fill of outcome.fills) {
            const { order } = fill;
            const held = positions.get(symbol) ?? { symbol, currency: order.currency, qty: 0, avgCost: 0 };
            const fx = run.fxToBase[order.currency];
            const commission = commissionOf(order.qty, fill.price) * fx;
            const settled = settle(cash, held, { action: fill.action, qty: order.qty, price: fill.price }, fx, commission);
            cash = settled.cash;
            const position = { ...held, ...settled.held };
            if (position.qty === 0) positions.delete(symbol);
            else positions.set(symbol, position);
            store.positions.set(run.id, position);
            store.fills.insert(run.id, { execId: `${order.id}.${clock}`, orderId: order.id, bracket: order.bracket, role: order.role, symbol, currency: order.currency, side: fill.action, qty: order.qty, price: fill.price, executedAt: clock, fxToBase: fx, commission });
            store.orders.fill(order.id, clock);
            events.push({ at: clock, kind: 'fill', symbol, text: t('{level} {symbol} exécuté : {action} {qty} à {price}.', { level: levelLabel(order.role), symbol, action: fill.action, qty: order.qty, price: fill.price }) });
            // An exit closes the bracket: the drawings that went with it go too.
            if (order.role !== 'entry') store.drawings.removeBracket(run.id, order.bracket);
            filled = true;
          }
          for (const gone of outcome.cancelled) {
            store.orders.cancel(gone.id);
            events.push({ at: clock, kind: 'cancelled', symbol, text: t('{level} {symbol} annulé par l’exécution de l’autre jambe.', { level: levelLabel(gone.role), symbol }) });
          }
          for (const kept of outcome.working) {
            const before = mine.find((o) => o.id === kept.id);
            if (before && before.qty !== kept.qty) store.orders.update({ id: kept.id, status: 'working', filledAt: null, qty: kept.qty, price: kept.price });
          }
          working = [...working.filter((o) => o.symbol !== symbol), ...outcome.working];
        }
        for (const level of levels.filter((l) => l.symbol === symbol)) {
          const before = previousClose.get(symbol);
          if (before !== undefined && Number.isFinite(before) && before !== bar.close && (before - level.price) * (bar.close - level.price) <= 0) {
            levelHit = true;
            events.push({ at: clock, kind: 'level', symbol, text: t('{symbol} a franchi {price} en clôture ({close}).', { symbol, price: level.price, close: bar.close }) });
          }
        }
        previousClose.set(symbol, bar.close);
      }
      // A dividend's ex-date on a stock held: the long is paid, the short pays.
      for (const dividend of store.events.onDay('dividend', parisDay(clock))) {
        const position = positions.get(dividend.symbol);
        if (!position || dividend.amount === null) continue;
        const paid = position.qty * dividend.amount * run.fxToBase[position.currency];
        cash += paid;
        events.push({ at: clock, kind: 'dividend', symbol: dividend.symbol, text: t('Dividende {symbol} : {amount} par action, {paid} au compte.', { symbol: dividend.symbol, amount: dividend.amount, paid: Math.round(paid * 100) / 100 }) });
      }
      store.equity.record(run.id, { time: clock, nav: navOf(cash, [...positions.values()], (symbol) => lastClose(symbol, clock), run.fxToBase), cash });
      store.runs.update(run.id, { clock, cash });
      if (stopHere()) return { clock, events, done: false };
      if (bars >= LAB_DEFAULTS.maxBarsPerWake) {
        events.push({ at: clock, kind: 'cap', symbol: null, text: t('{count} bougies sans réveil : tour forcé.', { count: bars }) });
        return { clock, events, done: false };
      }
    }
  }

  const describe = (events: readonly LabEvent[]) => (events.length === 0 ? t('Rien à signaler.') : events.map((e) => `${parisDay(e.at)} ${e.text}`).join(' '));

  function turnMessage(run: LabRun, n: number, events: readonly LabEvent[]): string {
    const head = t('Labo Flight Desk, run « {name} » (run_id {id}), tour {n} sur {max}, horloge au {day}, NAV {nav} {currency}.', { name: run.name, id: run.id, n, max: run.maxTurns, day: parisDay(run.clock), nav: Math.round(run.nav), currency: run.baseCurrency });
    const first = run.strategyVersion > 0 ? t('Premier tour : aucune position, stratégie v1 reprise d’un autre run (lab_get_strategy).') : t('Premier tour : aucune position, aucune stratégie encore écrite.');
    const body = n === 1 ? first : t('Depuis ton dernier tour : {events}', { events: describe(events) });
    const due = reviewDue(run.id);
    const review = due === null ? '' : ` ${t('Revue exigée avant tout nouvel ordre : lis lab_get_stats et écris une note review, ou une nouvelle version de ta stratégie.')}`;
    const blind = run.blind ? ` ${t('Run aveugle : valeurs, prix et dates masqués, référence {benchmark}. Ne cherche pas à les reconnaître : juge sur les bougies.', { benchmark: run.benchmark })}` : '';
    const holdout = run.holdout ? ` ${t('Run de validation hors échantillon : stratégie figée (ni nouvelle version ni backtest), applique-la telle qu’écrite.')}` : ` ${t('Période de recherche : lab_backtest teste une règle sur l’historique jusqu’à l’horloge.')}`;
    return `${head} ${body}${review}${blind}${holdout} ${t('Suis la compétence flight-desk-trader et termine par lab_end_turn.')}`;
  }

  function markStuck(runId: string, n: number, notice: string): void {
    const run = store.runs.get(runId);
    if (!run || run.turnOpenedAt === null) return;
    // The clock did not move: what the turn before ran through is still what the next opening must tell.
    const pending = store.turns.of(runId, 2).find((turn) => turn.n === n - 1)?.events ?? [];
    store.turns.end(runId, n, { clockEnd: run.clock, wake: null, summary: null, endedAt: now(), events: pending });
    store.runs.update(runId, { status: 'stuck', turnOpenedAt: null, notice });
    stepping.delete(runId);
    log(`Labo : run ${runId} bloqué. ${notice}`);
  }

  function arm(runId: string, n: number, openedAt: number): void {
    clearTimeout(timers.get(runId));
    const left = Math.max(0, openedAt + turnTimeoutMs - now());
    timers.set(runId, setTimeout(() => markStuck(runId, n, t('Tour {n} sans lab_end_turn de Hermes en {minutes} min.', { n, minutes: Math.round(turnTimeoutMs / MINUTE_MS) })), left).unref());
  }

  async function beginTurn(runId: string): Promise<void> {
    const run = store.runs.get(runId);
    if (!run || run.status !== 'playing' || run.turnOpenedAt !== null) return;
    if (run.turns >= run.maxTurns) {
      store.runs.update(runId, { status: 'paused', notice: t('Plafond de {count} tours atteint : relève-le pour continuer.', { count: run.maxTurns }) });
      stepping.delete(runId);
      return;
    }
    const n = run.turns + 1;
    const openedAt = now();
    const events = store.turns.latest(runId)?.events ?? [];
    store.turns.open(runId, { n, clockStart: run.clock, openedAt });
    store.runs.update(runId, { turnOpenedAt: openedAt, notice: null });
    try {
      await notify(turnMessage(withNav(run), n, events), `lab:${runId}:${n}`);
    } catch (failure) {
      markStuck(runId, n, t('Hermes injoignable : {error}', { error: failure instanceof Error ? failure.message : String(failure) }));
      return;
    }
    arm(runId, n, openedAt);
  }

  const next = (runId: string) => void beginTurn(runId).catch((failure: unknown) => log(`Labo : tour impossible sur ${runId} : ${failure instanceof Error ? failure.message : String(failure)}`));

  return {
    state,
    trades,
    reviewDue,
    createRun,
    runs: (): LabRun[] => store.runs.all().map(withNav),
    run: (runId: string): LabRun | null => {
      const run = store.runs.get(runId);
      return run ? withNav(run) : null;
    },
    // Turn after turn until the cap, a pause, or the end of the history.
    play(runId: string): LabRun | null {
      const run = store.runs.get(runId);
      if (!run || run.status === 'done') return run ? withNav(run) : null;
      stepping.delete(runId);
      store.runs.update(runId, { status: 'playing', notice: null });
      next(runId);
      return this.run(runId);
    },
    // One turn, then paused.
    step(runId: string): LabRun | null {
      const run = store.runs.get(runId);
      if (!run || run.status === 'done') return run ? withNav(run) : null;
      stepping.add(runId);
      store.runs.update(runId, { status: 'playing', notice: null });
      next(runId);
      return this.run(runId);
    },
    // The turn in flight ends as it will; no other follows.
    pause(runId: string): LabRun | null {
      const run = store.runs.get(runId);
      if (!run || run.status !== 'playing') return run ? withNav(run) : null;
      stepping.delete(runId);
      store.runs.update(runId, { status: 'paused', notice: null });
      return this.run(runId);
    },
    // Hermes' end of turn: the clock runs to its wake, and the next turn opens when the run plays on.
    endTurn(runId: string, wake: Wake, summary: string | null): EndTurnResult {
      const run = store.runs.get(runId);
      if (!run) return { kind: 'refused', reason: t('Run introuvable.') };
      if (run.turnOpenedAt === null) return { kind: 'refused', reason: t('Aucun tour en cours sur ce run.') };
      if (wake.bars === undefined && (wake.levels?.length ?? 0) === 0 && store.orders.working(runId).length === 0) {
        return { kind: 'refused', reason: t('Aucun ordre en attente : un réveil à l’exécution n’arriverait jamais. Demande des bougies (bars).') };
      }
      clearTimeout(timers.get(runId));
      timers.delete(runId);
      const n = run.turns + 1;
      const { clock, events, done } = advance(run, wake);
      store.turns.end(runId, n, { clockEnd: clock, wake, summary, endedAt: now(), events });
      const pausing = stepping.delete(runId) || run.status !== 'playing';
      const status = done ? 'done' : pausing ? 'paused' : 'playing';
      store.runs.update(runId, { turns: n, turnOpenedAt: null, status, notice: done ? events.at(-1)!.text : null });
      if (status === 'playing') setImmediate(() => next(runId));
      return { kind: 'ok', clock, events, status };
    },
    // After a restart: the turns left open are timed from when they opened, the runs playing go on.
    resume(): void {
      for (const run of store.runs.all()) {
        if (run.turnOpenedAt !== null) arm(run.id, run.turns + 1, run.turnOpenedAt);
        else if (run.status === 'playing') next(run.id);
      }
    },
    close(): void {
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    },
    // The day's figures the guard reads: entries placed on the clock's day, and the realized of the trades closed on it.
    dayFigures(runId: string, clock: number): { tradesToday: number; dayPnl: number } {
      const dayStart = parisTime(parisDay(clock));
      const closedToday = trades(runId).filter((trade) => trade.closedAt !== null && trade.closedAt >= dayStart && trade.closedAt < dayStart + DAY_MS);
      return { tradesToday: store.orders.entriesBetween(runId, dayStart, dayStart + DAY_MS), dayPnl: closedToday.reduce((sum, trade) => sum + (trade.pnl ?? 0), 0) };
    },
  };
}
