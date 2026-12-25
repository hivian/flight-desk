import type { DeskVoice } from './voice/desk-voice.ts';
import { gaveUp, type HermesVoice } from './voice/voice.ts';
import { createWrittenReply } from './analysis/written-reply.ts';
import { analysisTold, traderRecord } from './coaching/trader-record.ts';
import { maskHoldings } from './mcp/discreet.ts';
import { createAccountHistory, type FetchText } from './account-history/account-history.ts';
import { createAnalysisStore } from './analysis/analysis-store.ts';
import { requiredIndicatorsOf } from './analysis/required-indicators.ts';
import { askHermes } from './analysis/ask-hermes.ts';
import { readFileSync } from 'node:fs';
import type { ObservationState } from '../../shared/schemas.ts';
import { rebased } from '../../shared/risk.ts';
import type { BrokerGateway } from './broker/gateway.ts';
import { createScanner } from './broker/scanner.ts';
import { createCoachingStore } from './coaching/coaching-store.ts';
import { createRulesStore } from './coaching/rules-store.ts';
import type { Db } from './db/database.ts';
import { ChartSession, type ChartAnalysis, type ChartView, type CoachingNote, type Company, type Fundamentals, type NewsFeedState, type Period } from '../../shared/schemas.ts';
import { createDrawingSetStore } from './drawings/drawing-set-store.ts';
import { createDrawingStore } from './drawings/drawing-store.ts';
import { createFortuneoStore } from './fortuneo/fortuneo-store.ts';
import { createPrefStore } from './settings/pref-store.ts';
import { t } from '../../shared/text.ts';

import { HermesPrefs } from '../../shared/schemas.ts';
import { createMcpListener } from './mcp/mcp-listener.ts';
import { readScreen, type AnalysisDesk } from './mcp/analysis-tools.ts';
import { createAlertLog } from './monitor/alert-log.ts';
import { createPriceAlertStore } from './monitor/price-alerts.ts';
import { createHermesSettings } from './settings/hermes-settings.ts';
import { currentTrades, testTrades } from './trades/current-trades.ts';
import { dayRealized } from './trades/day-trades.ts';
import { createExecutionStore } from './trades/execution-store.ts';
import { createTradeTagStore } from './trades/trade-tags.ts';
import { JOURNAL_TAGS_PREF, journalTagsOf } from '../../shared/journal-tags.ts';
import { accountView } from './trading/account-view.ts';
import { createDayPnl } from './trading/day-pnl.ts';
import { createDecisionStore } from './trading/decision-store.ts';
import { createLimitStore, DEFAULT_LIMIT_CONFIG } from './trading/limit-store.ts';
import { createObservation, observationReport } from './trading/observation.ts';
import { createWatchlistStore } from './watchlist/watchlists-store.ts';
import type { FearGreedSource } from './sentiment/fear-greed.ts';
import { LAB_ENABLED } from '../../shared/lab.ts';
import { SHOWN_ANALYSES_PREF, shownAnalysesOf, shownAnalysisOf } from '../../shared/shown-analysis.ts';
import { createHarvester, type AlpacaDaily } from './lab/harvest.ts';
import { createLabStore } from './lab/lab-store.ts';
import { createPlayer } from './lab/player.ts';
import type { Lab } from './lab/lab.ts';
import { hermesNotifier } from './monitor/hermes.ts';
import type { TradeSummary } from '../../shared/schemas.ts';
import type { JournalReader } from './trades/journal-reader.ts';

const TRADER_ROUTE_MISSING = 'Hermes has no route for the lab: set it in Settings, Hermes.';
const UNKNOWN_CONTRACT = 'No news for {symbol}: add it to a watchlist first.';
const US_NEWS_ONLY = 'Alpaca only has news on US stocks: none for {symbol}.';

export type Desk = ReturnType<typeof createDesk>;

type DeskOptions = {
  onMcpError?: (failure: unknown) => void;
  // What the desk notes without failing: a Flex cash type it does not count. The engine's log; the console in tests.
  warn?: (line: string) => void;
  // IBKR's Flex service; a test passes a scripted one.
  fetchFlex?: FetchText;
  // The lists' database, common to both accounts; the account's own journal when none is given, as in the tests.
  lists?: Db;
  // A company's profile and events for Hermes, by symbol; none without Eulerpool's key.
  company?: (symbol: string) => Promise<Company | null>;
  // A stock's quarters for Hermes' chart analyses, by symbol; none without Eulerpool's key.
  fundamentals?: (symbol: string) => Promise<Fundamentals | null>;
  // An analysis Hermes answered: told to the pages.
  onAnalysis?: (analysis: ChartAnalysis) => void;
  // A note Hermes kept in the journal: told to the pages.
  onNote?: (note: CoachingNote) => void;
  // A stock's drawings, or its price alerts, changed by Hermes outside an analysis: told to the pages.
  onDrawings?: (symbol: string) => void;
  onPriceAlerts?: (symbol: string) => void;
  // The news tab's feed: its state and the headlines it holds, newest first.
  news?: () => NewsFeedState;
  // A stock's headlines over a window, from Alpaca, for what Hermes sees on the chart; none without its keys.
  stockNews?: AnalysisDesk['stockNews'];
  // The crypto Fear & Greed Index for Hermes' chart analyses; none in the tests.
  fearGreed?: FearGreedSource;
  // The lab's database, apart from every account; the journal itself when none is given, as in the tests.
  lab?: Db;
  // Whether the lab can be reached, by the page and by Hermes; its own tests turn it on.
  labOn?: boolean;
  // The live account's journal, read-only, while the desk is on another account: Hermes' dossier reads the real
  // account from it. Null on the live account itself, and in the tests.
  liveJournal?: JournalReader | null;
  // A company's profile and events by ISIN, for the lab's harvest (the stocks are not followed afterwards); none without Eulerpool's key.
  companyByIsin?: (isin: string) => Promise<Company | null>;
  // Alpaca's daily bars for the lab's harvest, read at each harvest; null without its keys (and in the tests).
  alpacaDaily?: () => AlpacaDaily | null;
  // The page talking with Hermes (Cmd+E): what he does on the desk reaches its screen; none in the tests.
  voice?: DeskVoice;
  // The API of Hermes' desk profile, which answers the messages typed to him; without it, the analyst's route does.
  hermesDesk?: HermesVoice | null;
  // Whether Eulerpool's key is given, for a fundamental analysis; taken as given in the tests.
  fundamentalsReady?: () => boolean;
};

// The engine's stores over one database, the views every part reads (trades, account), and the MCP listener
// Hermes connects to, which reads the same views.
export function createDesk(db: Db, gateway: BrokerGateway, now: () => number, { liveJournal = null, onMcpError = console.error, warn = console.warn, fetchFlex, lists = db, company = async () => null, fundamentals = async () => null, news = () => ({ state: 'off', problem: null, items: [] }), stockNews = () => null, onAnalysis = () => undefined, onNote, onDrawings = () => undefined, onPriceAlerts = () => undefined, fearGreed = async () => [], lab: labDb = db, labOn = LAB_ENABLED, companyByIsin = async () => null, alpacaDaily = () => null, voice, hermesDesk = null, fundamentalsReady = () => true }: DeskOptions = {}) {
  const watchlists = createWatchlistStore(lists);
  const priceAlerts = createPriceAlertStore(lists);
  // The brokers' statements (Fortuneo, DeGiro), apart from the account.
  const fortuneo = createFortuneoStore(lists);
  // The page's preferences, the same from every browser.
  const prefs = createPrefStore(lists);
  const store = createDecisionStore(db);
  const executions = createExecutionStore(db);
  const coaching = createCoachingStore(db);
  const tags = createTradeTagStore(db);
  const rules = createRulesStore(db);
  const limits = createLimitStore(db, DEFAULT_LIMIT_CONFIG);
  const hermes = createHermesSettings(db, now);
  const accountHistory = createAccountHistory(db, now, { get: fetchFlex, record: executions.record, account: () => gateway.accountId?.() ?? null, log: warn });
  const observation = createObservation(db, now);
  const drawings = createDrawingStore(db);
  const drawingSets = createDrawingSetStore(db);
  // Common to both accounts, as the lists: a conversation on a stock follows the trader from one to the other.
  const analyses = createAnalysisStore(lists);
  const alertLog = createAlertLog(db);
  // What the analyst reads for one kind of analysis only, served to it through MCP: the files its skill ships, read once.
  const analystReference = (name: string) => {
    try {
      return readFileSync(new URL(`../../hermes/prompts/skills/flight-desk-analyst/references/${name}.md`, import.meta.url), 'utf8');
    } catch {
      return '';
    }
  };
  const waveReference = analystReference('elliott-wave-rules');
  const fundamentalGuide = analystReference('fundamental-analysis');
  // The lab: Hermes trades alone on the harvested history, told each turn through its trader route. Its ledger is its
  // own; nothing of it reaches the broker's orders.
  const labStore = createLabStore(labDb);
  const lab: Lab = {
    store: labStore,
    player: createPlayer({
      store: labStore,
      now,
      notify: async (message, key) => {
        const target = hermes.traderTarget();
        if (!target) throw new Error(TRADER_ROUTE_MISSING);
        await hermesNotifier(target, now)({ key, message });
      },
      log: warn,
    }),
    harvester: createHarvester({ store: labStore, gateway, now, log: warn, company: companyByIsin, alpaca: alpacaDaily }),
  };
  // Every trade is rebuilt from every recorded fill: done again only once the database or the positions changed, not
  // at each of the account's pushes. The database changes by this engine (total_changes) or by another process writing
  // the same journal, a test suite or a script (data_version).
  const changes = db.prepare<[], { n: number }>('SELECT total_changes() AS n');
  let built: { key: string; trades: TradeSummary[] } | null = null;
  const trades = () => {
    const { positions, positionsKnown } = gateway.account();
    const key = `${changes.get()!.n} ${String(db.pragma('data_version', { simple: true }))} ${positionsKnown === false ? '?' : positions.map((p) => `${p.symbol}:${p.qty}`).join(',')}`;
    if (built?.key !== key) built = { key, trades: currentTrades(executions, gateway, store, coaching, tags, new Set(testTrades(db).read() ?? [])) };
    return built.trades;
  };
  // The day's realized, computed again only when a fill or a fee is written, or the day changes: the account is read at
  // each of the broker's pushes.
  let kept: { key: string; value: number } | null = null;
  const dayRealizedOf = (dayStart: number): number => {
    const key = `${executions.version()}@${dayStart}`;
    if (kept?.key !== key) kept = { key, value: dayRealized(executions.all(), dayStart) };
    return kept.value;
  };
  // The day's P&L counted from the desk's midnight, not on IBKR's clock: the day's loss, its lock and its alert read it.
  const dayPnl = createDayPnl(db);
  const account = () => accountView({ gateway, store, observing: observation.active, dayRealized: dayRealizedOf, dayPnl }, now());
  const observationState = (): ObservationState => {
    const last = observation.last();
    const since = last?.since ?? now();
    return { active: observation.active(), last, report: last && observationReport(last, now(), store.ordersSince(since), store.changesSince(since), limits.history(), trades()) };
  };
  // The last daily close: the side an alert is reached from is read against it, and a trade at the market starts there.
  const lastPrice = async (symbol: string) => (await gateway.bars(symbol, '1D').catch(() => [])).at(-1)?.close ?? null;
  const scanner = createScanner(gateway, now);
  // A stock a scan found is followed once Hermes reads it: its bars, then its context and fundamentals, come from there.
  const scannedBars = async (symbol: string, period: Period, to?: number, session?: ChartSession) => {
    await scanner.follow(symbol).catch(() => undefined);
    return gateway.bars(symbol, period, to, session);
  };
  const hermesPrefs = () => HermesPrefs.safeParse(prefs.get('hermes') ?? {}).data ?? HermesPrefs.parse({});
  const discreet = () => hermesPrefs().discreet;
  const analysisDesk: AnalysisDesk = {
    analyses,
    drawings,
    drawingSets,
    requiredIndicators: (kind) => requiredIndicatorsOf(prefs.get('chart'), kind),
    waveReference: () => waveReference,
    fundamentalGuide: () => fundamentalGuide,
    news,
    // Alpaca's news are the US stocks', by the contract's currency (followed, or as a scan found it): a European ticker
    // is often a US company's too (AIR is Airbus in Paris, AAR Corp. in New York). Checked before any request.
    stockNews: (symbol, from, to) => {
      const currency = gateway.instruments().find((i) => i.symbol === symbol)?.currency ?? scanner.listing(symbol)?.currency;
      if (currency === undefined) return Promise.reject(new Error(t(UNKNOWN_CONTRACT, { symbol })));
      return currency === 'USD' ? stockNews(symbol, from, to) : Promise.reject(new Error(t(US_NEWS_ONLY, { symbol })));
    },
    bars: scannedBars,
    // The chart's hours as its toggle shows them, kept with its preferences.
    chartSession: () => ChartSession.catch('regular').parse((prefs.get('chart') as { session?: unknown } | null)?.session),
    shownAnalysis: (symbol) => shownAnalysisOf(shownAnalysesOf(prefs.get(SHOWN_ANALYSES_PREF))[symbol], analyses.forSymbol(symbol), hermesPrefs().draws),
    account,
    discreet,
    priceAlerts: priceAlerts.waiting,
    talking: voice?.screen,
    fundamentals,
    company,
    fearGreed,
    onAnswer: onAnalysis,
    now,
    ask: (request) => askHermes({ analyses, hermes, now, fundamentalsReady }, request),
    told: voice?.did,
  };
  const journalTags = () => journalTagsOf(prefs.get(JOURNAL_TAGS_PREF));
  // What the trader sees on a chart, read as Hermes reads it: the voice at the desk tells him from it.
  const screen = (view: ChartView, maxRows?: number) => readScreen(analysisDesk, view, maxRows);
  // The trader's record, given to Hermes with each exchange; the exchange goes on without it when it cannot be read.
  const record = (symbol: string): string => {
    try {
      const told = traderRecord({ trades, account, limits: () => limits.current().limits, ordersSince: store.ordersSince, coaching, rules, mistakes: () => journalTags().mistakes, discreet, now }, symbol);
      const analysis = analysisTold(analyses.forSymbol(symbol), symbol, now());
      return [told, discreet() ? maskHoldings(analysis) : analysis].filter(Boolean).join('\n');
    } catch (failure) {
      warn(`Trader record unreadable: ${String(failure)}`);
      return 'His record: not available. Say so if it matters, never guess it.';
    }
  };
  const mcp = createMcpListener({
    desk: {
      trades,
      account,
      liveJournal,
      limits: () => limits.current().limits,
      bars: scannedBars,
      alertsSince: alertLog.deliveredSince,
      coaching,
      rules,
      journalTags,
      observation: observationState,
      company,
      marketContext: async (symbol) => {
        await scanner.follow(symbol).catch(() => undefined);
        return gateway.marketContext ? gateway.marketContext(symbol, await company(symbol).catch(() => null)) : null;
      },
      watchlists: () => watchlists.all(),
      scan: scanner.run,
      discreet,
      told: voice?.did,
      onNote,
      now,
    },
    analysis: analysisDesk,
    lab: labOn ? { store: labStore, player: lab.player, now, fxToEur: () => rebased(gateway.account().fxToBase, 'EUR') } : undefined,
    chart: {
      drawings,
      priceAlerts,
      instruments: () => gateway.instruments(),
      lastPrice,
      onDrawings,
      onPriceAlerts,
      drawsAtOnce: () => hermesPrefs().draws,
      told: voice?.did,
      now,
    },
    ...(voice ? { voice: { voice, instruments: () => gateway.instruments(), account, watchlists: () => watchlists.all(), lastPrice } } : {}),
    onRunEnded: (delivery, said) => {
      const id = analyses.delivered(delivery);
      const failed = id && analyses.fail(id, t('Hermes stopped without an analysis: {error}', { error: gaveUp(said) || 'empty answer' }), now());
      if (failed) onAnalysis?.(failed);
    },
    tokenMatches: hermes.tokenMatches,
    tokenSet: hermes.tokenSet,
    now,
    onError: onMcpError,
  });
  return {
    gateway,
    store,
    executions,
    drawings,
    drawingSets,
    analyses,
    watchlists,
    priceAlerts,
    scanner,
    fortuneo,
    prefs,
    limits,
    coaching,
    tags,
    rules,
    hermes,
    accountHistory,
    observation,
    observationState,
    alertLog,
    lab,
    labOn,
    mcp,
    screen,
    record,
    writtenReply: hermesDesk && createWrittenReply({ hermes: hermesDesk, analyses, shownAnalysis: analysisDesk.shownAnalysis, screen, record, deskVoice: voice, onAnswer: onAnalysis, now }),
    // The desk's listeners and clocks stopped: the MCP server, the lab's turns in flight.
    close: async () => {
      await mcp.close();
      lab.player.close();
    },
    fundamentalsReady,
    now,
    trades,
    account,
    dayPnl,
  };
}
