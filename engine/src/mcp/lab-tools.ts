import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { t } from '../../../shared/i18n.ts';
import { COMPUTED_INDICATORS, indicatorValues } from '../../../shared/indicator-values.ts';
import { LAB_CURRENCIES, LAB_DEFAULTS, LAB_NOTE_KINDS, LabNoteInput, LabRunInput, LabStrategyInput, minDollarVolumeOf, Wake, type LabDecision, type LabOrder, type LabSymbol } from '../../../shared/lab.ts';
import { benchmarkOf, sectorOf, universeOf } from '../../../shared/lab-universe.ts';
import { legIssue } from '../../../shared/orders.ts';
import { closedTrades, statsOf, type Closed, maxDrawdownOf, versusBenchmark } from '../../../shared/performance.ts';
import { firstIssueWithPath, MARKET_PRICE_RULE, OrderType, Side, TEXT_LENGTH, Ticker, type Bar, type FxRates, type TradeSummary } from '../../../shared/schemas.ts';
import { SWING_DEGREES, swingsOf, thresholdFor } from '../../../shared/swings.ts';
import { addDays, deskDay, deskMonday, deskTime, deskTimeZone } from '../../../shared/time.ts';
import { planIssueMessage } from '../../../shared/copy.ts';
import { planIssue } from '../../../shared/risk.ts';
import { BacktestInput, runBacktest } from '../lab/backtest.ts';
import { guardOrder, openRisk } from '../lab/guard.ts';
import { holdoutTime } from '../lab/player.ts';
import type { LabStore, StoredRun } from '../lab/lab-store.ts';
import type { Player } from '../lab/player.ts';
import { candlesOf, DEFAULT_COUNT, DRAWINGS_DESCRIPTION, DrawingInput, IndicatorChoice, MAX_COUNT, MAX_DRAWINGS, MAX_INDICATORS, parseDrawings } from './analysis-tools.ts';
import { DESK_CLOCK, READ_ONLY, readable, refusal } from './common.ts';

// fxToEur: the account's rates to the euro, fixed into a run Hermes starts, as into one the trader does.
export type LabDesk = { store: LabStore; player: Player; now: () => number; fxToEur: () => FxRates };

const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
const DEFAULT_LIST = 50;
const MAX_LIST = 500;
const STRATEGIES_SHOWN = 5;
const SCREEN_BARS = { short: 20, long: 60, adr: 20 };
const LabPeriod = z.enum(['1D', '1W']);
// The wake as the tools spell it, snake_case as their other arguments.
const WakeInput = z.object({
  bars: z.number().int().min(1).max(60).optional().describe('Wake after so many daily bars.'),
  on_fill: z.boolean().optional().describe('Wake at the first fill of a working order.'),
  levels: z.array(z.object({ symbol: Ticker, price: z.number().positive() })).max(20).optional().describe('Wake when a close crosses one of these prices.'),
});

const MONEY_NOTE = `Prices are in the stock's own currency; cash, nav, pnl and commissions in the run's base currency (baseCurrency), a USD stock converted at the run's fixed rate when the base is the euro. Commissions follow IBKR's fixed pricing (half a cent a share, a dollar at least); a market order and a triggered stop slip a tick. r is pnl over the risk to the planned stop. Times are days in ${deskTimeZone}: the clock is the last daily bar you see, orders fill from the next bar on, never on the bar you see.`;
const MAX_PROPOSALS = 50;
// The latest trades of a backtest sent back: the figures speak for the rest.
const MAX_BACKTEST_TRADES = 40;

// Daily bars folded week by week (the desk's Monday), the week stamped with its first bar.
export function weeklyBars(days: readonly Bar[]): Bar[] {
  const weeks: Bar[] = [];
  let week: string | null = null;
  for (const day of days) {
    const monday = deskMonday(day.time);
    const last = weeks.at(-1);
    if (!last || monday !== week) {
      weeks.push({ ...day });
      week = monday;
      continue;
    }
    last.high = Math.max(last.high, day.high);
    last.low = Math.min(last.low, day.low);
    last.close = day.close;
    last.volume += day.volume;
  }
  return weeks;
}

type StatsSummary = ReturnType<typeof summary>;
const summary = (trades: readonly Closed[]) => {
  const { curve: _curve, ...stats } = statsOf(trades);
  return stats;
};
const grouped = (trades: readonly Closed[], keyOf: (trade: Closed) => string): Record<string, StatsSummary> =>
  Object.fromEntries([...new Set(trades.map(keyOf))].map((key) => [key, summary(trades.filter((trade) => keyOf(trade) === key))]));

// Hermes' lab: a replay of the real daily history on a ledger of its own, where it reads up to the clock, places and
// manages its orders within the limits, keeps its strategy and its notes, and ends each turn saying when to be woken.
// Nothing here reaches a broker: the run's orders fill against the stored bars only.
export function registerLabTools(server: McpServer, { store, player, now, fxToEur }: LabDesk): void {
  const runOr = (runId: string): StoredRun | ReturnType<typeof refusal> => store.runs.get(runId) ?? refusal(t('Run introuvable.'));
  const isRefusal = (value: unknown): value is ReturnType<typeof refusal> => typeof value === 'object' && value !== null && 'isError' in value;
  // The run's stocks: the real ones, or their aliases in a blind run; a stock harvested under an older list is out.
  const inUniverse = (run: StoredRun, symbol: string) => universeOf(run.blind).some((item) => item.symbol === symbol);
  const holdout = (run: StoredRun) => run.startTime >= holdoutTime(run.blind);
  // A run reads the bars of the source it was created on, archived if the stocks were harvested again since.
  const sourced = (run: StoredRun) => store.barsOf(run.barSource);
  const barsOf = (run: StoredRun, symbol: string, period: '1D' | '1W', count: number): Bar[] => {
    if (!inUniverse(run, symbol)) return [];
    const days = sourced(run).upTo(symbol, run.clock, period === '1W' ? count * 5 + 5 : count);
    return (period === '1W' ? weeklyBars(days) : days).slice(-count);
  };
  const noBars = (symbol: string) => refusal(t('Aucune bougie pour {symbol} dans le labo : lis lab_list_symbols.', { symbol }));
  const orderId = (tradeId: string) => tradeId.slice(0, tradeId.lastIndexOf('.'));
  const setupOf = (trade: TradeSummary): string | null => store.orders.get(orderId(trade.id))?.decision?.setup ?? null;
  const versionOf = (trade: TradeSummary): number | null => store.orders.get(orderId(trade.id))?.decision?.strategyVersion ?? null;
  const withSetup = (trade: TradeSummary) => {
    const { review: _review, ...rest } = trade;
    return { ...rest, setup: setupOf(trade), strategyVersion: versionOf(trade) };
  };
  const notDone = (run: StoredRun) => (run.status === 'done' ? refusal(t('Fin de l’historique : la simulation est terminée.')) : null);
  // The average dollar volume over the last bars at the clock, in the stock's currency.
  const dollarVolume = (run: StoredRun, symbol: string): number | null => {
    const bars = sourced(run).upTo(symbol, run.clock, LAB_DEFAULTS.liquidityBars);
    return bars.length === 0 ? null : bars.reduce((sum, bar) => sum + bar.close * bar.volume, 0) / bars.length;
  };
  const liquid = (run: StoredRun, symbol: string) => (dollarVolume(run, symbol) ?? 0) >= minDollarVolumeOf(run.barSource);
  // A stock's next event of a kind after the clock's day; none in a run made before the events were harvested.
  // The events known when the run was created, none for one made before they were harvested.
  const nextEvent = (run: StoredRun, symbol: string, kind: 'report' | 'dividend') => (run.companyEvents ? store.events.nextAfter(symbol, kind, deskDay(run.clock), run.createdAt) : undefined);
  // Refused at its first harvest: its bars, if any, are a part. A stock whose replace failed keeps the bars it had.
  const refused = (known: LabSymbol) => known.failed !== null && known.harvestedAt === null;
  // The next report after the clock's day, when within the blackout: no entry the day before a publication.
  const reportAhead = (run: StoredRun, symbol: string) => {
    const day = deskDay(run.clock);
    const report = nextEvent(run, symbol, 'report');
    return report && report.day <= addDays(day, LAB_DEFAULTS.earningsBlackoutDays) ? report : undefined;
  };

  server.registerTool(
    'lab_list_runs',
    { description: 'The lab runs: id, name, status (ready, playing, paused, done, stuck), clock, turns done over the cap, NAV, where the bars it plays on come from (barSource: ibkr, alpaca, or simulated for a run on generated bars from an older journal, pinned at its creation) and whether it plays the dividends and the earnings blackout (companyEvents: those known at its creation; false for a run made before any was harvested). Your turn message names the run_id; this finds it again.', annotations: READ_ONLY },
    async () => readable(player.runs().map(({ id, name, status, clock, turns, maxTurns, nav, cash, capital, barSource, companyEvents }) => ({ id, name, status, clock, turns, maxTurns, nav, cash, capital, barSource, companyEvents }))),
  );

  server.registerTool(
    'lab_start_run',
    {
      description: `Start a run of your own and play it at once: its first turn comes to you as a new message. You set its frame: the period (start_day, end_day: a run starting before ${LAB_DEFAULTS.holdoutFrom} is research and stops at the eve of it whatever its last day; one starting then or later is a holdout run and takes a strategy written in research, each version once), the capital and its currency, the cap of turns (each turn is a model call: what the test needs, no more), blind or not (names, prices and dates masked: your memory of the market cannot trade for you), and the strategy taken over from another run (from_run, its run id and version). The risk limits are the trader's, as on every run. One run plays at a time: refused while another plays, so start the next one after lab_end_turn answered done.`,
      inputSchema: {
        name: z.string(),
        start_day: z.iso.date().optional().describe(`First day of the clock, ${LAB_DEFAULTS.startDay} by default (a year of history behind it for the indicators).`),
        end_day: z.iso.date().optional(),
        capital: z.number().positive().optional(),
        base_currency: z.enum(LAB_CURRENCIES).optional(),
        max_turns: z.number().int().positive().optional().describe(`${LAB_DEFAULTS.maxTurns} by default.`),
        blind: z.boolean().optional(),
        from_run: z.object({ run_id: z.string(), version: z.number().int().min(1) }).optional(),
      },
      annotations: WRITE,
    },
    async ({ name, start_day, end_day, capital, base_currency, max_turns, blind, from_run }) => {
      const playing = store.runs.all().find((run) => run.status === 'playing');
      if (playing) return refusal(t('Le run « {name} » joue déjà : un seul run à la fois.', { name: playing.name }));
      const input = LabRunInput.safeParse({ name, startDay: start_day, endDay: end_day, capital, baseCurrency: base_currency, maxTurns: max_turns, blind, fromRun: from_run && { runId: from_run.run_id, version: from_run.version } });
      if (!input.success) return refusal(firstIssueWithPath(input.error, t('Requête invalide.')));
      let created;
      try {
        created = player.createRun(input.data, fxToEur());
      } catch (failure) {
        return refusal(failure instanceof Error ? failure.message : String(failure));
      }
      const run = player.play(created.id)!;
      return readable({ started: true, run: { id: run.id, name: run.name, status: run.status, clock: run.clock, endTime: run.endTime, holdout: run.holdout, blind: run.blind, capital: run.capital, baseCurrency: run.baseCurrency, maxTurns: run.maxTurns, strategyVersion: run.strategyVersion } });
    },
  );

  server.registerTool(
    'lab_get_run',
    {
      description: `A run now: its clock (the last bar you see), status, turns done over the cap, capital, cash, NAV, the benchmark (SPY, MARCHE in a blind run) bought with the capital at the start and held (benchmarkNav: what you must beat, risk counted), whether the run is blind (names, prices and dates masked) or a holdout (the validation period, strategy frozen), the base currency and the fixed exchange rates, the last day when the run has one, where its bars come from (barSource, pinned at its creation: ibkr for IBKR's TRADES bars, alpaca for Alpaca's consolidated tape, both adjusted for splits only, dividends paid apart; simulated for generated ones, from an older journal or the demo, real in nothing), whether it plays the dividends and the earnings blackout (companyEvents: those known at its creation only), the risk open now in percent of the NAV against its cap (all positions to their stops and entries waiting, ${LAB_DEFAULTS.maxOpenRiskPct} % at most) and the cap of ${LAB_DEFAULTS.maxPerSector} stocks a sector, the risk limits in force (percent of NAV unless named; a breached one refuses the order, with no waiver: change the size or the stop, never ask for the limit to move), the version of your strategy, whether a review is due (then no new entry until you wrote a review note or a new version), the positions at their last close, the working orders (each leg with its bracket), what happened since your last turn (fills, legs cancelled, dividends, levels crossed), the turn in flight, and the trades count. ${MONEY_NOTE}`,
      inputSchema: { run_id: z.string() },
      annotations: READ_ONLY,
    },
    async ({ run_id }) => {
      const state = player.state(run_id);
      if (!state) return refusal(t('Run introuvable.'));
      const { run, positions, orders, events, strategy, turn, reviewDue } = state;
      const trades = player.trades(run_id);
      const due = player.reviewDue(run_id);
      return readable({
        run: { id: run.id, name: run.name, status: run.status, clock: run.clock, endTime: run.endTime, turns: run.turns, maxTurns: run.maxTurns, capital: run.capital, cash: run.cash, nav: run.nav, benchmark: run.benchmark, benchmarkNav: run.benchmarkNav, blind: run.blind, holdout: run.holdout, baseCurrency: run.baseCurrency, fxToBase: run.fxToBase, limits: run.limits.limits, strategyVersion: run.strategyVersion, notice: run.notice, barSource: run.barSource, companyEvents: run.companyEvents },
        openRiskPct: Math.round((openRisk({ positions, orders, fxToBase: run.fxToBase, lastClose: (symbol) => sourced(run).lastClose(symbol, run.clock) }) / run.nav) * 10_000) / 100,
        caps: { maxOpenRiskPct: LAB_DEFAULTS.maxOpenRiskPct, maxPerSector: LAB_DEFAULTS.maxPerSector },
        reviewDue,
        reviewReason: due === null ? null : due.reason === 'trades' ? `${LAB_DEFAULTS.reviewEveryTrades} trades closed under version ${run.strategyVersion}` : `the NAV fell ${LAB_DEFAULTS.reviewOnDrawdownPct} % from its peak under version ${run.strategyVersion}`,
        positions,
        workingOrders: orders,
        sinceLastTurn: events,
        turn: turn && { n: turn.n, clockStart: turn.clockStart, openedAt: turn.openedAt, inFlight: turn.endedAt === null },
        strategyWrittenAt: strategy?.writtenAt ?? null,
        trades: { closed: trades.filter((trade) => trade.closedAt !== null).length, open: trades.filter((trade) => trade.closedAt === null).length },
      });
    },
  );

  server.registerTool(
    'lab_list_symbols',
    {
      description: `The stocks the lab trades, at the run's clock: last close, change over ${SCREEN_BARS.short} and ${SCREEN_BARS.long} bars in percent, average daily range over ${SCREEN_BARS.adr} bars in percent, its sector, the dollar volume a day (millions, over ${LAB_DEFAULTS.liquidityBars} bars) and whether it makes the stock tradable (liquid: at least ${minDollarVolumeOf('ibkr') / 1e6} M a day on IBKR's bars, ${minDollarVolumeOf('alpaca') / 1e6} M on Alpaca's, whose volume counts the whole consolidated tape; an entry on another is refused), the next report and ex-dividend dates known after the clock (no entry within ${LAB_DEFAULTS.earningsBlackoutDays} days before a report; none in a run without companyEvents), bars available up to the clock. A cheap screen before reading charts: pick a few, then lab_get_bars and lab_get_indicators on them. \`benchmark\` names the one RS reads against (SPY, or MARCHE in a blind run).`,
      inputSchema: { run_id: z.string() },
      annotations: READ_ONLY,
    },
    async ({ run_id }) => {
      const run = runOr(run_id);
      if (isRefusal(run)) return run;
      const symbols = store.symbols.all().flatMap((known) => {
        const { symbol, name, currency, minTick, bars: barCount } = known;
        if (!inUniverse(run, symbol)) return [];
        const bars = sourced(run).upTo(symbol, run.clock, SCREEN_BARS.long + 1);
        const last = bars.at(-1);
        if (!last || refused(known)) return [];
        const change = (back: number) => {
          const from = bars.at(-1 - back);
          return from ? Math.round(((last.close / from.close - 1) * 100) * 10) / 10 : null;
        };
        const ranges = bars.slice(-SCREEN_BARS.adr).map((bar) => ((bar.high - bar.low) / bar.close) * 100);
        const adrPct = ranges.length ? Math.round((ranges.reduce((sum, range) => sum + range, 0) / ranges.length) * 100) / 100 : null;
        const volume = dollarVolume(run, symbol);
        return [{
          symbol, name, sector: sectorOf(symbol), currency, minTick, close: last.close, lastBar: last.time,
          [`change${SCREEN_BARS.short}Pct`]: change(SCREEN_BARS.short), [`change${SCREEN_BARS.long}Pct`]: change(SCREEN_BARS.long), adrPct,
          dollarVolumeM: volume === null ? null : Math.round(volume / 1e5) / 10, liquid: (volume ?? 0) >= minDollarVolumeOf(run.barSource),
          nextReport: nextEvent(run, symbol, 'report')?.day ?? null, nextExDividend: nextEvent(run, symbol, 'dividend')?.day ?? null,
          bars: barCount,
        }];
      });
      return readable({ clock: run.clock, benchmark: benchmarkOf(run.blind), symbols });
    },
  );

  server.registerTool(
    'lab_get_bars',
    {
      description: `A stock's bars up to the run's clock (OHLCV, times in ${deskTimeZone}), oldest first, on the daily unit or the weekly one folded from it. Never a bar after the clock: what comes next is what you trade.`,
      inputSchema: { run_id: z.string(), symbol: z.string(), period: LabPeriod.default('1D'), count: z.number().int().min(1).max(MAX_COUNT).default(DEFAULT_COUNT) },
      annotations: READ_ONLY,
    },
    async ({ run_id, symbol, period, count }) => {
      const run = runOr(run_id);
      if (isRefusal(run)) return run;
      const bars = barsOf(run, symbol, period, count);
      return bars.length === 0 ? noBars(symbol) : readable({ symbol, period, clock: run.clock, bars });
    },
  );

  server.registerTool(
    'lab_get_indicators',
    {
      description: `Any indicator of the desk's chart computed on a stock's lab bars up to the clock, as the chart draws it, on the bars before too (warm-up included). Each line's values follow \`times\` (${deskTimeZone}), null where not yet defined. VRVP gives the volume profile of the bars returned. RS reads against the run's benchmark by default (SPY, MARCHE in a blind run), or the one you name among its stocks. Indicators: ${COMPUTED_INDICATORS.join(', ')}.`,
      inputSchema: { run_id: z.string(), symbol: z.string(), period: LabPeriod.default('1D'), indicators: z.array(IndicatorChoice).min(1).max(MAX_INDICATORS), count: z.number().int().min(1).max(MAX_COUNT).default(DEFAULT_COUNT) },
      annotations: READ_ONLY,
    },
    async ({ run_id, symbol, period, indicators, count }) => {
      const run = runOr(run_id);
      if (isRefusal(run)) return run;
      const candles = candlesOf(barsOf(run, symbol, period, MAX_COUNT));
      if (candles.length === 0) return noBars(symbol);
      const shown = candles.slice(-count);
      return readable({
        symbol,
        period,
        clock: run.clock,
        times: shown.map((c) => DESK_CLOCK.format(c.timestamp).slice(0, 10)),
        indicators: indicators.map(({ name, params, benchmark }) => {
          const against = name === 'RS' ? (benchmark ?? benchmarkOf(run.blind)) : null;
          const reference = against ? candlesOf(barsOf(run, against, period, MAX_COUNT)) : undefined;
          if (reference?.length === 0) return { name, error: t('Aucune bougie pour {symbol} dans le labo : lis lab_list_symbols.', { symbol: against ?? '' }) };
          const values = indicatorValues(name, name === 'VRVP' ? shown : candles, params, { benchmark: reference });
          if (!values) return { name, error: t('Inconnu ici. Indicateurs : {known}.', { known: COMPUTED_INDICATORS.join(', ') }) };
          const lines = Object.fromEntries(Object.entries(values.lines).map(([label, line]) => [label, line.slice(-count)]));
          return { name, params: params ?? 'défaut', ...(against ? { benchmark: against } : {}), lines, ...(values.summary ? { summary: values.summary } : {}) };
        }),
      });
    },
  );

  server.registerTool(
    'lab_get_swings',
    {
      description: "A stock's swings up to the clock, as a zigzag finds them on its lab bars: the market's turns, each at its bar's high or low, oldest first, at three degrees (large, medium, small: about 6, 10 and 20 turns) or at the thresholds in percent you ask.",
      inputSchema: {
        run_id: z.string(),
        symbol: z.string(),
        period: LabPeriod.default('1D'),
        count: z.number().int().min(10).max(MAX_COUNT).default(MAX_COUNT),
        thresholds: z.array(z.number().positive().max(80)).min(1).max(5).optional(),
      },
      annotations: READ_ONLY,
    },
    async ({ run_id, symbol, period, count, thresholds }) => {
      const run = runOr(run_id);
      if (isRefusal(run)) return run;
      const bars = barsOf(run, symbol, period, count);
      if (bars.length === 0) return noBars(symbol);
      const degrees = thresholds ? thresholds.map((threshold, i) => ({ name: `threshold ${i + 1}`, threshold })) : SWING_DEGREES.map(({ name, turns }) => ({ name, threshold: thresholdFor(bars, turns) }));
      return readable({ symbol, period, clock: run.clock, bars: bars.length, degrees: degrees.map(({ name, threshold }) => ({ name, thresholdPct: threshold, swings: swingsOf(bars, threshold) })) });
    },
  );

  server.registerTool(
    'lab_list_trades',
    {
      description: `The run's trades, newest first, rebuilt from its fills: entry and exit prices, qty, pnl net of commissions, r, the decision of the entry (thesis, invalidation, stop, target), the setup you named and the strategy version then. ${MONEY_NOTE}`,
      inputSchema: { run_id: z.string(), status: z.enum(['closed', 'open', 'all']).default('all'), limit: z.number().int().min(1).max(MAX_LIST).default(DEFAULT_LIST) },
      annotations: READ_ONLY,
    },
    async ({ run_id, status, limit }) => {
      const run = runOr(run_id);
      if (isRefusal(run)) return run;
      const trades = player
        .trades(run_id)
        .filter((trade) => status === 'all' || (status === 'closed') === (trade.closedAt !== null))
        .toSorted((a, b) => b.openedAt - a.openedAt)
        .slice(0, limit);
      return readable({ baseCurrency: run.baseCurrency, trades: trades.map(withSetup) });
    },
  );

  server.registerTool(
    'lab_get_stats',
    {
      description: 'The run measured, on its closed trades: all of them, then by setup, by strategy version and by stock (trades, wins, losses, win rate, pnl, profit factor, average win and loss, expectancy in R, total R, max drawdown in the base currency, streaks, holding times in ms); and the equity: capital, NAV now, return in percent, deepest fall from a peak in percent, bars run; against the benchmark held over the same bars (its return, the beta of the run to it, the alpha a year in percent: what the run made beyond the market it carried); and the backtests run so far (every one is a trial: the more, the more a good figure may owe to luck). Read it before you change the strategy: a setup is kept or retired on its figures, over enough trades (20 and more), never on a feeling.',
      inputSchema: { run_id: z.string(), since_version: z.number().int().min(0).optional().describe('Count only the trades opened under this strategy version or a later one.') },
      annotations: READ_ONLY,
    },
    async ({ run_id, since_version }) => {
      const run = runOr(run_id);
      if (isRefusal(run)) return run;
      const all = player.trades(run_id);
      const closed = closedTrades(all).filter((trade) => since_version === undefined || (versionOf(trade) ?? 0) >= since_version);
      const equity = store.equity.of(run_id);
      const deepest = maxDrawdownOf(equity.map((point) => point.nav));
      const nav = equity.at(-1)?.nav ?? run.capital;
      const benchmark = benchmarkOf(run.blind);
      const closes = equity.map((point) => sourced(run).lastClose(benchmark, point.time));
      const usable = closes.every((close) => close !== null);
      const versus = usable ? versusBenchmark(equity.map((point) => point.nav), closes as number[]) : null;
      const pct = (value: number) => Math.round(value * 10) / 10;
      return readable({
        baseCurrency: run.baseCurrency,
        closedTrades: closed.length,
        openTrades: all.length - closedTrades(all).length,
        all: summary(closed),
        bySetup: grouped(closed, (trade) => setupOf(trade) ?? 'sans setup'),
        byStrategyVersion: grouped(closed, (trade) => `v${versionOf(trade) ?? 0}`),
        bySymbol: grouped(closed, (trade) => trade.symbol),
        equity: { capital: run.capital, nav, returnPct: Math.round((nav / run.capital - 1) * 1000) / 10, maxDrawdownPct: Math.round(deepest * 1000) / 10, bars: Math.max(0, equity.length - 1) },
        benchmark: {
          symbol: benchmark,
          returnPct: usable && closes.length > 1 ? pct((closes.at(-1)! / closes[0]! - 1) * 100) : null,
          maxDrawdownPct: usable ? pct(maxDrawdownOf(closes as number[]) * 100) : null,
          beta: versus ? Math.round(versus.beta * 100) / 100 : null,
          alphaPct: versus ? pct(versus.alphaPct) : null,
          correlation: versus ? Math.round(versus.correlation * 100) / 100 : null,
        },
        backtests: store.backtests.count(run_id),
      });
    },
  );

  server.registerTool(
    'lab_backtest',
    {
      description: `Test a setup as rules on every stock of the run at once, from the history's start to the run's clock, never past it: the research a fund does before a rule trades. Hundreds of trades where the run's turns give a few, in seconds and without a turn. Played with the run's execution (fills at the next open or at a stop past the signal bar, the ledger's fees and slippage, stop before target on the same bar) and its limits (risk per trade, size, cash, the risk open at once at ${LAB_DEFAULTS.maxOpenRiskPct} %, ${LAB_DEFAULTS.maxPerSector} stocks a sector, the liquidity floor, no entry ${LAB_DEFAULTS.earningsBlackoutDays} days before a report). Rules are expressions read at a bar's close: fields open, high, low, close, volume; functions SMA(n[, field]), EMA(n[, field]), RSI(n), ATR(n), ROC(n[, field]) in percent, HIGHEST(n[, field]) (high by default), LOWEST(n[, field]) (low by default), RVOL(n); \`x[k]\` reads k bars back; \`bench.\` reads the benchmark; + - * /, comparisons > < >= <=, crosses_above, crosses_below; and, or, not. Example: entry \`close > SMA(200) and SMA(50) > SMA(200) and RSI(14) < 40 and bench.close > bench.SMA(200)\`, stop \`close - 2 * ATR(14)\`, target_r 2.5, exit \`close < SMA(50)\`. The answer: trades, win rate, expectancy in R, profit factor, total R, return, deepest fall, Sharpe, time in the market, the benchmark's return over the same span, beta and alpha, each year apart (a rule that works one year in four is luck), the trades, and the count of backtests on this run. Every backtest is kept and counted. Refused in a holdout run.`,
      inputSchema: { run_id: z.string(), ...BacktestInput.shape },
      annotations: WRITE,
    },
    async ({ run_id, ...asked }) => {
      const run = runOr(run_id);
      if (isRefusal(run)) return run;
      if (holdout(run)) return refusal(t('Run de validation : pas de backtest, la stratégie est figée et la période ne doit rien apprendre à la recherche.'));
      const input = BacktestInput.parse(asked);
      const benchmark = benchmarkOf(run.blind);
      const universe = universeOf(run.blind).filter((item) => input.symbols === undefined || input.symbols.includes(item.symbol));
      const unknown = (input.symbols ?? []).filter((symbol) => !inUniverse(run, symbol));
      if (unknown.length > 0) return refusal(t('Hors du labo : {symbols}. Lis lab_list_symbols.', { symbols: unknown.join(', ') }));
      const all = (symbol: string) => sourced(run).between(symbol, 0, run.clock);
      const stocks = universe.flatMap((item) => {
        const known = store.symbols.get(item.symbol);
        if (!known || refused(known)) return [];
        return [{ symbol: item.symbol, currency: known.currency, minTick: known.minTick, sector: item.sector, bars: all(item.symbol), reports: run.companyEvents ? store.events.of(item.symbol, run.createdAt).filter((event) => event.kind === 'report').map((event) => event.day) : [] }];
      });
      const benchBars = all(benchmark);
      const outcome = runBacktest(input, { stocks, benchmark: benchBars, from: input.from ? deskTime(input.from) : (benchBars[0]?.time ?? 0), to: Math.min(run.clock, holdoutTime(run.blind) - 1), capital: run.capital, fxToBase: run.fxToBase, limits: run.limits, minDollarVolume: minDollarVolumeOf(run.barSource) });
      if (outcome.kind === 'refused') return refusal(outcome.reason);
      const { run_id: _id, ...spec } = { run_id, ...input };
      store.backtests.insert(run_id, { id: randomUUID(), createdAt: now(), clock: run.clock, name: input.name, spec, result: outcome.result });
      return readable({ trial: store.backtests.count(run_id), result: outcome.result, trades: outcome.trades.slice(-MAX_BACKTEST_TRADES), tradesShown: Math.min(outcome.trades.length, MAX_BACKTEST_TRADES) });
    },
  );

  server.registerTool(
    'lab_list_backtests',
    {
      description: 'The backtests run on this run, newest first: the rules as given (with the hypothesis written before), when (the clock then) and what they made. Read them before testing again: a variation of a rule already tested is another trial, not a new idea.',
      inputSchema: { run_id: z.string(), limit: z.number().int().min(1).max(MAX_LIST).default(20) },
      annotations: READ_ONLY,
    },
    async ({ run_id, limit }) => {
      const run = runOr(run_id);
      if (isRefusal(run)) return run;
      return readable({ total: store.backtests.count(run_id), backtests: store.backtests.of(run_id, limit) });
    },
  );

  server.registerTool(
    'lab_get_strategy',
    {
      description: `Your strategy as you wrote it, the latest version first with the reason of each change (the ${STRATEGIES_SHOWN} latest). Empty before you write one: write it on your first turn, with lab_write_strategy.`,
      inputSchema: { run_id: z.string() },
      annotations: READ_ONLY,
    },
    async ({ run_id }) => {
      const run = runOr(run_id);
      if (isRefusal(run)) return run;
      return readable({ version: run.strategyVersion, strategies: store.strategy.all(run_id).slice(0, STRATEGIES_SHOWN) });
    },
  );

  server.registerTool(
    'lab_get_drawings',
    {
      description: `Your drawings on a stock's lab chart (levels, lines, zones, annotations): id, tool, points (${deskTimeZone} time, price), text, look, pane. Build on them, do not redraw them; lab_draw removes the stale ones.`,
      inputSchema: { run_id: z.string(), symbol: z.string() },
      annotations: READ_ONLY,
    },
    async ({ run_id, symbol }) => {
      const run = runOr(run_id);
      if (isRefusal(run)) return run;
      return readable(store.drawings.of(run_id, symbol).map(({ id, tool, points, text, style, pane }) => ({ id, tool, points: points.map((p) => ({ time: DESK_CLOCK.format(p.timestamp).slice(0, 10), price: p.value })), ...(text ? { text } : {}), ...(style ? { style } : {}), ...(pane ? { pane } : {}) })));
    },
  );

  server.registerTool(
    'lab_place_order',
    {
      description:
        "Place a bracket on the run's ledger: an entry (at the market at the next open; a limit or a stop at its price, filled when a later bar reaches it), its stop and its target, sized by the risk in percent of the NAV (risk_pct, the planned loss to the stop) or by the shares (qty). The same checks as the trader's ticket, with no waiver: the plan's shape, the stop against the last close, the limits in force, the cash (no margin: the notional must fit); and the lab's own: no entry while a review is due, none on a stock under the liquidity floor, none within three days before its report, the risk open at once (all positions to their stops and the entries waiting, this one included) at ${LAB_DEFAULTS.maxOpenRiskPct} % of the NAV at most, ${LAB_DEFAULTS.maxPerSector} stocks of a sector at most. A refusal says why; change the size or the stop, never argue the limit. The thesis says what you expect and why, the invalidation what would prove you wrong, the setup names the pattern you trade (one word or two, the same for the same pattern: the stats group by it). Fills come on the next bars: end your turn with a wake on the fill. The answer gives the bracket id: tie your drawings to it with lab_draw, they go when it closes.",
      inputSchema: {
        run_id: z.string(),
        symbol: Ticker,
        side: Side,
        order_type: OrderType.default('LMT'),
        entry: z.number().positive().optional().describe('The entry price of a LMT or STP entry; left out at the market (MKT).'),
        stop: z.number().positive(),
        target: z.number().positive(),
        risk_pct: z.number().positive().max(10).optional(),
        qty: z.number().int().positive().optional(),
        thesis: z.string().trim().min(TEXT_LENGTH.min).max(TEXT_LENGTH.max),
        invalidation: z.string().trim().min(TEXT_LENGTH.min).max(TEXT_LENGTH.max),
        setup: z.string().trim().min(1).max(40),
      },
      annotations: WRITE,
    },
    async ({ run_id, symbol, side, order_type, entry, stop, target, risk_pct, qty, thesis, invalidation, setup }) => {
      const run = runOr(run_id);
      if (isRefusal(run)) return run;
      const over = notDone(run);
      if (over) return over;
      const known = store.symbols.get(symbol);
      const last = sourced(run).lastClose(symbol, run.clock);
      if (!inUniverse(run, symbol) || !known || refused(known) || last === null) return noBars(symbol);
      if ((order_type === 'MKT') !== (entry === undefined)) return refusal(t(MARKET_PRICE_RULE));
      const due = player.reviewDue(run_id);
      if (due !== null) return refusal(t('Revue exigée avant tout nouvel ordre : lis lab_get_stats et écris une note review, ou une nouvelle version de ta stratégie.'));
      if (!liquid(run, symbol)) return refusal(t('{symbol} sous le plancher de liquidité ({floor} M par jour sur {count} bougies) : pas d’entrée.', { symbol, floor: minDollarVolumeOf(run.barSource) / 1e6, count: LAB_DEFAULTS.liquidityBars }));
      const report = reportAhead(run, symbol);
      if (report) return refusal(t('Résultats {symbol} le {day} : pas d’entrée la veille d’une publication.', { symbol, day: report.day }));
      const state = player.state(run_id)!;
      const guarded = guardOrder(
        { symbol, currency: known.currency, side, orderType: order_type, entry: entry ?? null, stop, target, riskPct: risk_pct, qty },
        { nav: state.run.nav, cash: run.cash, fxToBase: run.fxToBase, limits: run.limits, positions: state.positions, orders: state.orders, ...player.dayFigures(run_id, run.clock), last, lastClose: (s) => sourced(run).lastClose(s, run.clock), sectorOf },
      );
      if (guarded.kind === 'refused') return refusal(guarded.reason);
      const bracket = randomUUID();
      const decision: LabDecision = { thesis, invalidation, setup, strategyVersion: run.strategyVersion, riskPct: risk_pct ?? null, checks: guarded.checks, stop, target };
      const leg = (role: LabOrder['role'], orderType: LabOrder['orderType'], price: number | null): LabOrder => ({ id: `${bracket}-${role}`, symbol, currency: known.currency, side, role, orderType, price, qty: guarded.qty, bracket, status: 'working', placedAt: run.clock, filledAt: null, decision: role === 'entry' ? decision : null });
      store.orders.insert(run_id, leg('entry', order_type, entry ?? null));
      store.orders.insert(run_id, leg('stop', 'STP', stop));
      store.orders.insert(run_id, leg('target', 'LMT', target));
      return readable({ placed: true, bracket, qty: guarded.qty, entry: guarded.plan.entry, stop, target, checks: guarded.checks.filter((check) => check.state !== 'ok') });
    },
  );

  server.registerTool(
    'lab_change_order',
    {
      description: "Move a working order's price: a stop or a target (a stop stays on the losing side of the entry, a target on the winning one, both against the last close), or an entry not yet filled. The size of a stop or a target can be cut down to part of the position, never raised past it; an entry's size does not change: cancel it and place again.",
      inputSchema: { run_id: z.string(), order_id: z.string(), price: z.number().positive().optional(), qty: z.number().int().positive().optional() },
      annotations: WRITE,
    },
    async ({ run_id, order_id, price, qty }) => {
      const run = runOr(run_id);
      if (isRefusal(run)) return run;
      const order = store.orders.get(order_id);
      if (!order || order.runId !== run_id) return refusal(t('Ordre introuvable : {id}', { id: order_id }));
      if (order.status !== 'working') return refusal(t('Cet ordre n’est plus en attente ({status}).', { status: order.status }));
      if (price === undefined && qty === undefined) return refusal(t('Donne un prix ou une quantité.'));
      const last = sourced(run).lastClose(order.symbol, run.clock) ?? order.price ?? 0;
      let next = { ...order };
      if (price !== undefined) {
        if (order.orderType === 'MKT') return refusal(t(MARKET_PRICE_RULE));
        if (order.role !== 'entry') {
          const entry = store.orders.bracket(run_id, order.bracket).find((leg) => leg.role === 'entry');
          const reference = entry?.status === 'filled' ? last : entry?.price ?? last;
          const issue = legIssue(order.side, reference, { stop: order.role === 'stop' ? price : null, target: order.role === 'target' ? price : null });
          if (issue) return refusal(planIssueMessage(issue, order.side));
        }
        next = { ...next, price };
      }
      if (qty !== undefined) {
        if (order.role === 'entry') return refusal(t('La taille d’une entrée ne se change pas : annule-la et replace-la.'));
        const held = Math.abs(store.positions.of(run_id).find((p) => p.symbol === order.symbol)?.qty ?? 0);
        const most = Math.max(held, order.qty);
        if (qty > most) return refusal(t('La quantité ne peut pas dépasser {most} : la position tenue, ou la taille de l’ordre tant que son entrée n’est pas exécutée.', { most }));
        next = { ...next, qty };
      }
      store.orders.update({ id: next.id, status: 'working', filledAt: null, qty: next.qty, price: next.price });
      if (next.price !== order.price) store.changes.record(run_id, { orderId: order.id, at: run.clock, change: 'price', before: order.price, after: next.price });
      if (next.qty !== order.qty) store.changes.record(run_id, { orderId: order.id, at: run.clock, change: 'qty', before: order.qty, after: next.qty });
      return readable({ changed: true, order: { id: next.id, role: next.role, price: next.price, qty: next.qty } });
    },
  );

  server.registerTool(
    'lab_cancel_order',
    {
      description: 'Cancel a working order. Cancelling an entry takes its stop and target with it; cancelling the stop of a position held leaves it unprotected, which the limits do not allow for long: place another.',
      inputSchema: { run_id: z.string(), order_id: z.string() },
      annotations: WRITE,
    },
    async ({ run_id, order_id }) => {
      const run = runOr(run_id);
      if (isRefusal(run)) return run;
      const order = store.orders.get(order_id);
      if (!order || order.runId !== run_id) return refusal(t('Ordre introuvable : {id}', { id: order_id }));
      if (order.status !== 'working') return refusal(t('Cet ordre n’est plus en attente ({status}).', { status: order.status }));
      const gone = order.role === 'entry' ? store.orders.bracket(run_id, order.bracket).filter((leg) => leg.status === 'working') : [order];
      for (const leg of gone) {
        store.orders.cancel(leg.id);
        store.changes.record(run_id, { orderId: leg.id, at: run.clock, change: 'cancel', before: null, after: null });
      }
      return readable({ cancelled: gone.map((leg) => leg.id) });
    },
  );

  server.registerTool(
    'lab_close_position',
    {
      description: "Close a position at the market: it sells (or buys back) the whole position at the next bar's open, and cancels its working stop and target. End your turn with a wake on the fill.",
      inputSchema: { run_id: z.string(), symbol: Ticker },
      annotations: WRITE,
    },
    async ({ run_id, symbol }) => {
      const run = runOr(run_id);
      if (isRefusal(run)) return run;
      const over = notDone(run);
      if (over) return over;
      const position = store.positions.of(run_id).find((p) => p.symbol === symbol);
      if (!position || position.qty === 0) return refusal(t('Aucune position {symbol} à clôturer.', { symbol }));
      const exits = store.orders.working(run_id).filter((o) => o.symbol === symbol && o.role !== 'entry');
      for (const leg of exits) {
        store.orders.cancel(leg.id);
        store.changes.record(run_id, { orderId: leg.id, at: run.clock, change: 'cancel', before: null, after: null });
        store.drawings.removeBracket(run_id, leg.bracket);
      }
      const bracket = `close-${randomUUID()}`;
      const close: LabOrder = { id: `${bracket}-target`, symbol, currency: position.currency, side: position.qty > 0 ? 'LONG' : 'SHORT', role: 'target', orderType: 'MKT', price: null, qty: Math.abs(position.qty), bracket, status: 'working', placedAt: run.clock, filledAt: null, decision: null };
      store.orders.insert(run_id, close);
      return readable({ closing: true, order: close.id, qty: close.qty, cancelled: exits.map((leg) => leg.id) });
    },
  );

  server.registerTool(
    'lab_write_strategy',
    {
      description: 'Write your strategy, whole, as a new version: the setups you trade and their rules (entry, stop, target, size), the market conditions you need, what you do not trade, how you manage a position, and the figures that made you change (from lab_get_stats). Every order from then on carries this version; the stats compare versions. Change it on evidence, not on one trade, one thing at a time, and write in it the hypothesis of the version and the figure that would retire it. `body` is your research note, Markdown; `rules` gives each setup as rules the trader could follow by hand on a chart (its name as its orders carry it, the bars read, the universe and its filters, the entry trigger, the stop, the exit, the size, what voids it), with the numbers and the indicator settings, no adjective. Refused in a holdout run: there the strategy is frozen. In the desk\'s language.',
      inputSchema: { run_id: z.string(), ...LabStrategyInput.shape },
      annotations: WRITE,
    },
    async ({ run_id, body, reason, rules }) => {
      const run = runOr(run_id);
      if (isRefusal(run)) return run;
      if (holdout(run)) return refusal(t('Run de validation : la stratégie est figée, elle se juge telle qu’elle a été écrite.'));
      const version = run.strategyVersion + 1;
      store.strategy.write(run_id, { version, writtenAt: run.clock, body, reason, ...(rules ? { rules } : {}) });
      store.runs.update(run_id, { strategyVersion: version });
      return readable({ written: true, version });
    },
  );

  server.registerTool(
    'lab_write_note',
    {
      description: `Keep a note of the run, in the desk's language: a turn note (what you saw, did and why, short), a review (your reading of the stats, what changes), a lesson (a rule you draw from several trades). Kinds: ${LAB_NOTE_KINDS.join(', ')}. The trader reads them in the Lab view.`,
      inputSchema: { run_id: z.string(), ...LabNoteInput.shape },
      annotations: WRITE,
    },
    async ({ run_id, kind, body }) => {
      const run = runOr(run_id);
      if (isRefusal(run)) return run;
      const id = randomUUID();
      store.notes.write(run_id, { id, writtenAt: run.clock, kind, body });
      return readable({ recorded: true, id });
    },
  );

  server.registerTool(
    'lab_draw',
    {
      description: `Leave drawings on a stock's lab chart, the levels and lines your decision rests on, and remove the ones no longer true (their ids from lab_get_drawings). Give the bracket id of the trade they belong to: they are erased when it closes. ${DRAWINGS_DESCRIPTION}`,
      inputSchema: { run_id: z.string(), symbol: Ticker, drawings: z.array(DrawingInput).max(MAX_DRAWINGS).default([]), remove: z.array(z.string()).max(MAX_DRAWINGS).default([]), bracket: z.string().optional().describe('The bracket these drawings go with, from lab_place_order; left out for a level that outlives a trade.') },
      annotations: WRITE,
    },
    async ({ run_id, symbol, drawings, remove, bracket }) => {
      const run = runOr(run_id);
      if (isRefusal(run)) return run;
      const parsed = parseDrawings(drawings, symbol);
      if ('error' in parsed) return refusal(parsed.error);
      const removed = remove.filter((id) => store.drawings.remove(run_id, id));
      for (const drawing of parsed.drawings) store.drawings.insert(run_id, drawing, run.clock, bracket ?? null);
      return readable({ drawn: parsed.drawings.map((d) => d.id), removed });
    },
  );

  server.registerTool(
    'lab_propose_trade',
    {
      description: `Propose a trade for the trader's paper account, from a strategy the lab has proved: the trader opens it in the ticket, or dismisses it. Never an order: nothing leaves without the trader. Allowed only from a holdout run (the validation period, strategy frozen), once its version has closed ${LAB_DEFAULTS.proposalMinTrades} trades or more there with a drawdown of ${LAB_DEFAULTS.proposalMaxDrawdownPct} % at worst: a strategy goes to the paper account only after a period its research never saw. Prices in the stock's currency as the live market stands now (read it with get_bars and get_indicators on the desk), the setup named as in the strategy, the thesis and the invalidation written for the trader.`,
      inputSchema: {
        run_id: z.string(),
        symbol: Ticker,
        side: Side,
        order_type: OrderType.default('LMT'),
        entry: z.number().positive().optional(),
        stop: z.number().positive(),
        target: z.number().positive(),
        risk_pct: z.number().positive().max(10),
        thesis: z.string().trim().min(TEXT_LENGTH.min).max(TEXT_LENGTH.max),
        invalidation: z.string().trim().min(TEXT_LENGTH.min).max(TEXT_LENGTH.max),
        setup: z.string().trim().min(1).max(40),
      },
      annotations: WRITE,
    },
    async ({ run_id, symbol, side, order_type, entry, stop, target, risk_pct, thesis, invalidation, setup }) => {
      const run = runOr(run_id);
      if (isRefusal(run)) return run;
      if (!holdout(run)) return refusal(t('Seul un run de validation (dès le {day}) propose au compte démo : la stratégie doit d’abord tenir sur une période que sa recherche n’a pas vue.', { day: LAB_DEFAULTS.holdoutFrom }));
      const record = player.versionRecord(run_id);
      if (!record) return refusal(t('Aucune stratégie écrite : rien à proposer.'));
      if (record.closed < LAB_DEFAULTS.proposalMinTrades || record.maxDrawdownPct > LAB_DEFAULTS.proposalMaxDrawdownPct) {
        return refusal(t('La version {version} compte {closed} trades clos et un drawdown de {dd} % : il en faut {min} au plus à {max} % pour proposer au compte démo.', { version: record.version, closed: record.closed, dd: record.maxDrawdownPct, min: LAB_DEFAULTS.proposalMinTrades, max: LAB_DEFAULTS.proposalMaxDrawdownPct }));
      }
      if ((order_type === 'MKT') !== (entry === undefined)) return refusal(t(MARKET_PRICE_RULE));
      const issue = planIssue({ side, entry: entry ?? (stop + target) / 2, stop, target });
      if (issue) return refusal(planIssueMessage(issue, side));
      const id = randomUUID();
      store.proposals.insert({ id, runId: run_id, symbol, side, orderType: order_type, entry: entry ?? null, stop, target, riskPct: risk_pct, thesis, invalidation, setup, at: now(), status: 'proposed' });
      return readable({ proposed: true, id, version: record.version });
    },
  );

  server.registerTool(
    'lab_list_proposals',
    { description: 'Your trade proposals for the paper account, newest first, with what the trader did of each (proposed, opened in the ticket, dismissed).', inputSchema: { run_id: z.string().optional(), limit: z.number().int().min(1).max(MAX_PROPOSALS).default(DEFAULT_LIST) }, annotations: READ_ONLY },
    async ({ run_id, limit }) => readable(run_id ? store.proposals.of(run_id, limit) : store.proposals.all(limit)),
  );

  server.registerTool(
    'lab_end_turn',
    {
      description: `End your turn: the clock runs on, bar by bar, filling what the bars reach, until the wake you ask for: after so many bars (bars, 1 to 60), at the first fill (on_fill, when orders are waiting), or when a close crosses a level (levels). The first met wakes you; the end of the history or ${LAB_DEFAULTS.maxBarsPerWake} bars end any wait. Give a short summary of the turn for the record. Nothing you placed fills before the clock moves.`,
      inputSchema: { run_id: z.string(), wake: WakeInput, summary: z.string().trim().max(TEXT_LENGTH.max).optional() },
      annotations: WRITE,
    },
    async ({ run_id, wake: asked, summary: text }) => {
      const wake = Wake.safeParse({ bars: asked.bars, onFill: asked.on_fill, levels: asked.levels });
      if (!wake.success) return refusal(firstIssueWithPath(wake.error, t('Un réveil demande des bougies, une exécution ou un niveau.')));
      const ended = player.endTurn(run_id, wake.data, text ?? null);
      if (ended.kind === 'refused') return refusal(ended.reason);
      return readable({ ended: true, clock: ended.clock, status: ended.status, events: ended.events, at: now() });
    },
  );
}
