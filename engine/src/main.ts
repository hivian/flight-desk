import { createDeskVoice } from './voice/desk-voice.ts';
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { messageOf } from '../../shared/errors.ts';
import { MODE_COPY } from '../../shared/copy.ts';
import { DAY_MS, HOUR_MS, MINUTE_MS } from '../../shared/time.ts';
import { STREAM_EVENT } from '../../shared/api.ts';
import { t } from '../../shared/text.ts';
import { ACCOUNT_CHOICES, type AccountChoice, type CoachingNote, type DeskAlert, type NoticeKind, type NoticePlace, type PriceAlert } from '../../shared/schemas.ts';
import { alertKind, noteKind, wants } from '../../shared/notices.ts';
import { noteBrief } from '../../shared/note-form.ts';
import { LAB_UNIVERSE } from '../../shared/lab-universe.ts';
import { createAccountSession, NeedsLogin, type Running } from './account-session.ts';
import { z } from 'zod';
import { SimulatedBroker, type SimBook } from './broker/simulated-broker.ts';
import { deskSetting } from './db/desk-setting.ts';
import { alpacaDailyBars, checkAlpacaKeys, createAlpacaMarket, type AlpacaKeys } from './broker/alpaca-market.ts';
import { createExecutionStore } from './trades/execution-store.ts';
import { createDockerApi } from './broker/docker-api.ts';
import { stopGateway } from './broker/gateway-command.ts';
import type { BrokerGateway } from './broker/gateway.ts';
import { IbkrGateway } from './broker/ibkr-gateway.ts';
import { localHostnames, readEngineConfig } from './config.ts';
import { observationRequest } from './coaching/review-requests.ts';
import { carrySetUp } from './db/carry-set-up.ts';
import { openDatabase, type Db } from './db/database.ts';
import { claimJournal, journalRefusal } from './db/journal-owner.ts';
import { gatherLists } from './db/gather-lists.ts';
import { createDesk } from './desk.ts';
import { buildAccountlessServer, buildServer } from './server.ts';
import { createDeskAuth } from './settings/desk-auth.ts';
import { createLogoStore } from './watchlist/logos.ts';
import { checkEulerpoolKey } from './fundamentals/eulerpool.ts';
import { createFundamentalsStore } from './fundamentals/fundamentals-store.ts';
import { createUsIsins } from './fundamentals/us-isins.ts';
import { NO_KEY } from './fundamentals/isin-cache.ts';
import { createFearGreed } from './sentiment/fear-greed.ts';
import { awaitsOutcome, companyEvents, createCompanyStore, type CompanyEvents } from './fundamentals/company.ts';
import { deskDay } from '../../shared/time.ts';
import { clock } from './monitor/alerts.ts';
import { scoreAnalyses } from './analysis/analysis-scoring.ts';
import { atLoginWindow, createGatewayWatchdog, HUNG_WHEN_PICKED_MS, LOG_SPAN, readLoginState, stuckRestart } from './broker/gateway-watchdog.ts';
import { hermesNotifier } from './monitor/hermes.ts';
import { analysisBrief } from './analysis/analysis-notice.ts';
import { CHANNEL_PREFIX, createMonitor, deliver, onChannel, ONCE } from './monitor/monitor.ts';
import { createDevices } from './monitor/devices.ts';
import { mailNotifier } from './monitor/mail.ts';
import { createCloseWatch, createPriceAlertStore, priceAlertMessage, sendPriceAlerts } from './monitor/price-alerts.ts';
import { createPushFeed } from './http.ts';
import { createNewsFeed, createSwitchableNews, stockNews } from './news/news-feed.ts';
import { createDataKeys } from './settings/data-keys.ts';
import { createMailSettings } from './settings/mail-settings.ts';
import { createWebhookSettings } from './settings/webhook-settings.ts';
import { webhookNotifier } from './monitor/webhook.ts';
import type { Alert } from './monitor/alerts.ts';
import { checkAnthropicKey, createDockerStack, journalHermesSetup, mcpAddress } from './settings/docker-stack.ts';
import { newsSymbols } from '../../shared/news-rules.ts';
import { createWatchlistStore, FIRST_LIST, FIRST_WATCHLIST } from './watchlist/watchlists-store.ts';
import { createRoleMemory, fillEvent, fillRole, FRESH_FILL_MS } from './trades/fill-events.ts';
import { createJournalReader, LIVE_SNAPSHOT_KEY, type AccountSnapshot } from './trades/journal-reader.ts';
import { createPrefStore } from './settings/pref-store.ts';

const EXECUTIONS_POLL_MS = 15_000;
const MONITOR_MS = 30_000;
// The live account's snapshot for the days the desk is elsewhere.
const SNAPSHOT_MS = 60_000;
// The live gateway's container log read for a restart stuck.
const WATCHDOG_MS = MINUTE_MS;
// Hermes' analyses scored against the daily closes.
const SCORE_ANALYSES_MS = HOUR_MS;
// A request without an answer after this is given up: Hermes' session ended without recording (1 Dec. 2026).
const ANALYSIS_TIMEOUT_MS = 30 * MINUTE_MS;
const ANALYSIS_SWEEP_MS = MINUTE_MS;
// A price alert reached is sent to Hermes within this, and tried again for a day while its route fails.
const PRICE_ALERT_SEND_MS = 5_000;
const PRICE_ALERT_RETRY_MS = DAY_MS;
// A close alert is judged within this of its bar's close (of the closing auction's wait, for the bell's bar).
const CLOSE_ALERT_MS = MINUTE_MS;
// How often the account's report is considered: AccountHistory says when it is due, once a day.
const FLEX_CHECK_MS = 15 * MINUTE_MS;
// How often the account in use is looked at, for another one to take its place when it is cut off.
const LIVE_LOOK_MS = 5_000;
// The client id that asks a gateway whether IBKR answers: not the desk's own, which the trader may be opening it with.
const ASKING_CLIENT = 100;
// Time for the answer to the switch request to leave before the server it came through closes.
const SWITCH_DELAY_MS = 200;
// How long a switch request waits for an account to open, and the start for one not chosen: well under Cloudflare's 100 s.
const SWITCH_ANSWER_MS = 20_000;
// How long the start waits for the account chosen: the library sends IBKR 40 requests a second, some six a stock, and lists
// of 300 stocks take about 50 s (21 Dec. 2026); given 20 s, the desk came back on the Simulation at every restart.
// ponytail: past some 400 stocks it is short again; follow them after the account opens, then.
const START_CHOSEN_MS = 75_000;

// Every file the engine writes (database, journals, password hash) is its owner's alone.
process.umask(0o077);

const config = readEngineConfig(process.env);
if (config.leftoverBroker) console.warn('DESK_BROKER is no longer read (IB Gateway is always tried, the Simulation runs on Alpaca): remove it from .env.');
const auth = createDeskAuth(config.authPath, Date.now);
// Without its account, the desk is shut and the first to open it creates it.
if (!auth.required()) console.warn('No desk account yet: open the desk in your browser to create it (or npm run set-password).');

// The account the desk trades, kept across restarts. Each has its own database: trades, decisions and verdicts of the
// paper account never mix with the live one's.
const choiceFile = join(dirname(config.dbPath), 'desk-account.json');
// The paper journal was data/desk.db before it took its account's name: moved once, with its WAL files, before it opens.
const LEGACY_PAPER_DB = 'desk.db';
function moveLegacyJournal(path: string): void {
  const legacy = join(dirname(path), LEGACY_PAPER_DB);
  if (legacy === path || existsSync(path) || !existsSync(legacy)) return;
  for (const suffix of ['', '-wal', '-shm']) if (existsSync(`${legacy}${suffix}`)) renameSync(`${legacy}${suffix}`, `${path}${suffix}`);
}
moveLegacyJournal(config.dbPath);
// The lists, common to both accounts: only the positions differ. Gathered once from the journals, which each kept
// their own before.
const listsDb = openDatabase(config.listsPath);
// The lab's bars and runs, apart from every account.
const labDb = openDatabase(config.labPath);
gatherLists(listsDb, [config.dbPath, config.liveDbPath]);
// The stocks of the open account, its positions and lists, whose headlines all pass; none between two accounts.
const NO_STOCKS: ReadonlySet<string> = new Set();
let followedStocks = (): ReadonlySet<string> => NO_STOCKS;
// The optional sources' keys, given in the page (or taken once from .env): read at each use, so that a key given takes
// effect at once.
const dataKeys = createDataKeys(join(dirname(config.authPath), 'data-keys.json'), { alpaca: config.alpaca, eulerpool: config.eulerpoolKey });
// The SMTP account the alerts are mailed with, given in the page.
const mail = createMailSettings(join(dirname(config.authPath), 'mail.json'));
// The trader's webhook, given in the page.
const webhook = createWebhookSettings(join(dirname(config.authPath), 'webhook.json'));
// The trader's devices that take the desk's notifications, page closed included.
const devices = createDevices(join(dirname(config.authPath), 'devices.json'), { warn: (failure) => console.warn('Notification not sent to a device', failure) });
// Alpaca's market data elsewhere (the tests' stand-in, ALPACA_MARKET_URL): its REST and its streams at that address.
const alpacaAt = config.alpacaMarketUrl
  ? {
      fetcher: ((url: URL, init?: RequestInit) => fetch(new URL(`${url.pathname}${url.search}`, config.alpacaMarketUrl!), init)) as typeof fetch,
      connect: (url: string) => new WebSocket(new URL(new URL(url).pathname, config.alpacaMarketUrl!.replace(/^http/, 'ws'))),
    }
  : {};
// Alpaca's headlines for the news tab, the same whatever the account: one stream for the engine's whole run, made again
// when its keys change.
const news = createSwitchableNews(() => {
  const keys = dataKeys.alpaca();
  return (
    keys &&
    createNewsFeed({
      ...keys,
      ...alpacaAt,
      file: join(dirname(config.dbPath), 'news.json'),
      now: Date.now,
      log: (message) => console.warn(`News: ${message}`),
      followed: () => followedStocks(),
    })
  );
});
const logos = createLogoStore(join(dirname(config.dbPath), 'logos'));
const fundamentals = createFundamentalsStore(join(dirname(config.dbPath), 'fundamentals'), dataKeys.eulerpool);
// The Simulation's ISINs for Eulerpool, Alpaca naming none: kept beside its copies, a stock searched once ever.
const usIsins = createUsIsins({ file: join(dirname(config.dbPath), 'fundamentals', 'us-isins.json'), key: dataKeys.eulerpool, log: (line) => console.warn(line) });
const company = createCompanyStore(join(dirname(config.dbPath), 'fundamentals'), dataKeys.eulerpool);
// The lab's: every report and dividend since the history's start, where the desk keeps two years.
const companyHistory = createCompanyStore(join(dirname(config.dbPath), 'fundamentals'), dataKeys.eulerpool, { history: true });
// The Simulation's prices it may still name, from when it also ran on simulated ones, are left aside.
const savedChoice = (): AccountChoice => {
  try {
    const { mode } = JSON.parse(readFileSync(choiceFile, 'utf8'));
    return ACCOUNT_CHOICES.includes(mode) ? mode : 'paper';
  } catch {
    return 'paper';
  }
};
const DB_PATH: Record<AccountChoice, string> = { paper: config.dbPath, live: config.liveDbPath, sim: config.simDbPath };
// Alpaca's market data names no company: the lab's universe does.
const nameOf = (symbol: string) => LAB_UNIVERSE.find((item) => item.symbol === symbol)?.name ?? null;
const ACCOUNT_LOG: Record<AccountChoice, string> = { paper: 'Paper account open.', live: 'LIVE account open.', sim: 'Simulation open.' };
// Runs the docker command line, both outputs together: the live gateway's container log, its restart. In a container
// (Docker Compose), the same two through the Docker API's proxy. The log is read whole: a gateway's grows by some 200 KB a
// day until its container is made again.
const dockerApi = config.dockerUrl ? createDockerApi(config.dockerUrl) : null;
const docker =
  dockerApi?.cli ??
  ((...args: string[]) =>
    new Promise<string>((resolve, reject) => execFile('docker', args, { maxBuffer: 128_000_000 }, (failure, stdout, stderr) => (failure ? reject(failure) : resolve(`${stdout}\n${stderr}`)))));
// The desk run whole by Docker Compose: its secrets made at its first start, the credentials the page gives applied by
// restarting what reads them, and the voice on Hermes' API key it made.
const MCP_PORT = 8652;
const stack = config.stack ? createDockerStack({ ...config.stack, docker: dockerApi, mcpPort: MCP_PORT, log: (line) => console.warn(line) }) : null;
const voice = stack && !config.voice.hermes ? { ...config.voice, hermes: { url: config.voiceHermesUrl, key: stack.hermesApiKey } } : config.voice;

// What the live gateway is given to close before Docker kills it: no graceful close is needed, IBKR ends the session with
// the connection.
const LIVE_STOP_SECONDS = 5;

// What every server of the desk is given, an account open or none.
const shellOptions = {
  auth,
  // Each key tried on its source, read-only, before it is kept.
  dataSources: { keys: dataKeys, remakeNews: news.remake, checkAlpaca: (keys: AlpacaKeys) => checkAlpacaKeys(keys, alpacaAt.fetcher), checkEulerpool: checkEulerpoolKey },
  mail: { settings: mail, notifier: mailNotifier },
  webhook: { settings: webhook, notifier: webhookNotifier },
  devices,
  gatewayScreen: config.gatewayScreen,
  accountSwitch: { switchTo: (mode: AccountChoice, stay?: boolean) => session.switchTo(mode, stay), askLive: (window: string) => session.askLive(window), giveUpLive: (window: string) => session.giveUpLive(window), loginState: () => readLoginState(docker, config.liveContainer), logout: () => session.logout(), state: () => session.state() },
  news,
  logos,
  stack,
  checkAnthropic: checkAnthropicKey,
  webRoot: config.webRoot,
  allowedHosts: localHostnames(config.extraAllowedHosts),
};

const LIVE_NOT_CONNECTED = 'Live account not connected: pick it to log in to IBKR.';
// Without a place: the page says where the keys go (under the account picked, Settings › Data elsewhere).
const SIM_NEEDS_KEYS = 'The Simulation needs free Alpaca keys.';

type Prepared = { mode: AccountChoice; db: Db; gateway: BrokerGateway; claim?: () => void };
const SIM_BOOK_KEY = 'sim-alpaca-book';

// Opens the account's database and its broker connection, and checks that IBKR names the account as asked: a desk
// believing it trades paper while connected to the live account is the one mistake this guards against. The Simulation
// opens SimulatedBroker on Alpaca's market, whose orders fill as its prices reach them, on its own journal.
async function prepare(mode: AccountChoice, signal: AbortSignal): Promise<Prepared> {
  if (mode === 'live' && !auth.required()) {
    throw new Error('Set the desk’s password first (npm run set-password): the live account does not open without it.');
  }
  const alpaca = mode === 'sim' ? dataKeys.alpaca() : null;
  if (mode === 'sim' && !alpaca) throw new Error(SIM_NEEDS_KEYS);
  const path = DB_PATH[mode];
  const fresh = !existsSync(path);
  const db = openDatabase(path);
  try {
    if (fresh && mode !== 'paper' && existsSync(config.dbPath)) carrySetUp(db, config.dbPath);
    const watchlists = createWatchlistStore(listsDb);
    // The stocks of the lists, and those a price alert waits on: their quotes are what triggers it.
    const followed = [...new Map([...watchlists.followed(), ...createPriceAlertStore(listsDb).followed()].map((item) => [item.symbol, item])).values()];
    if (alpaca) {
      // The lists are the desk's, as on the IBKR accounts: their US stocks on Alpaca's prices, the others listed
      // without any. Its own fills, kept in its journal, rebuild its positions and cash.
      watchlists.seed(FIRST_LIST, FIRST_WATCHLIST);
      const market = createAlpacaMarket({ ...alpaca, ...alpacaAt, now: Date.now, log: (line) => console.warn(`Alpaca: ${line}`), nameOf });
      // Its working orders kept in its journal's settings, beside the fills.
      const book = deskSetting(db, SIM_BOOK_KEY, z.custom<SimBook>((value) => typeof value === 'object' && value !== null && Array.isArray((value as SimBook).orders)));
      const gateway = new SimulatedBroker({ market, journal: createExecutionStore(db).all(), book, isins: usIsins });
      // Alpaca failing leaves them unavailable for now, asked again each minute: never a reason not to open.
      try {
        await market.followAll([...watchlists.followed(), ...followed]);
      } catch (failure) {
        gateway.close();
        throw failure;
      }
      return { mode, db, gateway };
    }
    watchlists.seed(FIRST_LIST, FIRST_WATCHLIST);
    const port = mode === 'live' ? config.ibkr.livePort : config.ibkr.port;
    // Quoted from the start: nothing, until the desk says what it uses (`createQuoteInterest`).
    const host = mode === 'live' ? config.ibkr.liveHost : config.ibkr.host;
    const gateway = await IbkrGateway.connect({ ...config.ibkr, host, port, watchlist: followed, quoted: new Set(), failFast: mode === 'live', signal }).catch(async (failure: unknown) => {
      if (mode !== 'live' || signal.aborted) throw failure;
      // Hung on its way out (a STOP sent while it was cut from IBKR, a daily restart gone wrong): restarted now, the
      // window the page opens is its login window, not "Shutdown progress" until the watchdog's turn.
      const log = await docker('logs', '--since', LOG_SPAN, config.liveContainer).catch(() => '');
      if (stuckRestart(log, Date.now(), HUNG_WHEN_PICKED_MS) !== null) await docker('restart', '-t', String(LIVE_STOP_SECONDS), config.liveContainer).catch(() => undefined);
      throw new NeedsLogin(LIVE_NOT_CONNECTED);
    });
    if (gateway.account().mode !== mode) {
      const announced = gateway.account().mode;
      gateway.close();
      throw new Error(t('IBKR reports a {announced} on the {wanted}’s port: for safety, nothing is opened.', { announced: MODE_COPY[announced].account.toLowerCase(), wanted: MODE_COPY[mode].account.toLowerCase() }));
    }
    const accountId = gateway.accountId();
    const refusal = journalRefusal(db, mode, accountId);
    if (refusal) {
      gateway.close();
      throw new Error(refusal);
    }
    return { mode, db, gateway, claim: () => claimJournal(db, mode, accountId) };
  } catch (failure) {
    db.close();
    throw failure;
  }
}

const discard = ({ db, gateway }: Prepared) => {
  gateway.close?.();
  db.close();
};

async function start({ mode, db, gateway, claim }: Prepared): Promise<Running> {
  claim?.();
  // The passes that need the broker stop with it on a logout; the others (Flex, Hermes' requests) run until the desk
  // closes. A closing desk waits for the passes under way before its database closes.
  const timers = { broker: [] as NodeJS.Timeout[], desk: [] as NodeJS.Timeout[] };
  const inFlight = new Set<Promise<void>>();
  // A company by its symbol, for Hermes: none for a stock without an ISIN; without the key, or when Eulerpool fails or
  // does not know the stock, why.
  const isinOf = async (symbol: string) => gateway.instruments().find((i) => i.symbol === symbol)?.isin ?? (await gateway.isinFor?.(symbol)) ?? null;
  const companyOf = async (symbol: string) => {
    if (!company.configured) throw new Error(NO_KEY);
    const isin = await isinOf(symbol);
    return isin ? company.get(isin) : null;
  };
  // `chartPriced`, as the chart's route says it: the stock's own closes price the ratios.
  const fundamentalsOf = async (symbol: string) => {
    if (!fundamentals.configured) throw new Error(NO_KEY);
    const instrument = gateway.instruments().find((i) => i.symbol === symbol);
    const isin = instrument ? await isinOf(symbol) : null;
    if (!instrument || !isin) return null;
    const found = await fundamentals.get(isin);
    return { ...found, chartPriced: found.currency === instrument.currency };
  };
  // The crypto Fear & Greed Index, for the chart and Hermes alike.
  const fearGreed = createFearGreed();
  // The real account as the desk keeps it for the days it is elsewhere: a snapshot of what IBKR lists (positions,
  // value), taken every minute of a live session and as it closes, beside the lists; and the real account's journal,
  // read with that snapshot while the desk is on another account (Hermes' dossier reads it on a Sunday).
  const snapshots = createPrefStore(listsDb);
  const snapshotLive = () => {
    const account = gateway.account();
    if (mode !== 'live' || !account.connected || account.positionsKnown === false || !Number.isFinite(account.nav)) return;
    snapshots.set(LIVE_SNAPSHOT_KEY, { takenAt: Date.now(), nav: account.nav, positions: account.positions.map(({ symbol, currency, qty, avgCost }) => ({ symbol, currency, qty, avgCost })) } satisfies AccountSnapshot, Date.now());
  };
  const liveJournal = mode !== 'live' && existsSync(config.liveDbPath) ? createJournalReader(openDatabase(config.liveDbPath), () => snapshots.get(LIVE_SNAPSHOT_KEY)) : null;
  // The page talking with Hermes: the words heard and what he does on the desk, told to it on the live stream.
  const deskVoice = createDeskVoice((event) => pushes.push(STREAM_EVENT.voice, event));
  const desk = createDesk(db, gateway, Date.now, {
    voice: deskVoice,
    hermesDesk: voice.hermes,
    fundamentalsReady: () => dataKeys.eulerpool() !== null,
    liveJournal,
    onMcpError: (failure) => app.log.error(failure, 'MCP call from Hermes failed'),
    warn: (line) => app.log.warn(line),
    lists: listsDb,
    lab: labDb,
    company: companyOf,
    companyByIsin: async (isin) => (companyHistory.configured ? companyHistory.get(isin).catch(() => null) : null),
    alpacaDaily: () => {
      const keys = dataKeys.alpaca();
      return keys && ((symbol, from, until) => alpacaDailyBars(keys, symbol, from, until, alpacaAt.fetcher));
    },
    fundamentals: fundamentalsOf,
    fearGreed,
    news: () => news.state(),
    stockNews: (symbol, from, to) => {
      const keys = dataKeys.alpaca();
      return keys && stockNews(keys, symbol, from, to, Date.now, alpacaAt.fetcher);
    },
    // Drawn or posed by Hermes outside an analysis, by voice: the pages ask for the stock's drawings or alerts again.
    onDrawings: (symbol) => pushes.push(STREAM_EVENT.drawings, { symbol }),
    onPriceAlerts: (symbol) => pushes.push(STREAM_EVENT.priceAlerts, { symbol }),
    // A note of Hermes, the week's review down to its detail, and a finished analysis in brief go to the trader's webhook
    // too; of Sunday's notes, the summary alone, which has a line on each stock.
    onNote,
    onAnalysis: (analysis) => {
      pushes.push(STREAM_EVENT.analysis, analysis);
      if (analysis.status === 'done') post('analysis', { key: `analysis-done:${analysis.id}`, message: analysisBrief(analysis) });
    },
  });
  // What the trader takes away from the pages (Settings › Notifications), read as each one leaves.
  const wanted = (place: NoticePlace, kind: NoticeKind) => wants(desk.prefs.get('notifications'), place, kind);
  function onNote(note: CoachingNote): void {
    pushes.push(STREAM_EVENT.note, note);
    if (note.kind !== 'note' || !note.symbol) post(noteKind(note.kind), { key: `note:${note.id}`, message: noteBrief(note) });
  }
  // Posted once to the trader's webhook, when it is set and takes that kind.
  // ponytail: not tried again when the webhook does not answer; the journal has it.
  function post(kind: NoticeKind, message: Alert): void {
    const url = webhook.url();
    if (!url || !wanted('webhook', kind)) return;
    deliver([onChannel(CHANNEL_PREFIX.webhook, message)], webhookNotifier(url), desk.alertLog, Date.now(), ONCE).catch((failure: unknown) => app.log.warn(failure, 'Webhook send not recorded'));
  }
  const { executions, account, limits, alertLog, hermes, mcp, accountHistory, observation } = desk;
  if (desk.labOn) {
    // The lab's runs left playing or mid-turn at the last stop go on.
    desk.lab.player.resume();
    // The companies' events of the stocks harvested without them, once Eulerpool's key is there.
    if (companyHistory.configured) desk.lab.harvester.fillEvents();
  }
  // Each fill read is told to the pages at once, with what it did: the entry, the stop or the target of an order; each
  // price alert reached too.
  const pushes = createPushFeed();
  devices.follow(pushes.feed, mode, (kind) => wanted('phone', kind));
  const roles = createRoleMemory();
  gateway.onAccount(roles.remember);
  const app = buildServer({
    ...desk,
    ...shellOptions,
    liveOutage: { state: session.outage, watch: session.onOutage },
    pushes: pushes.feed,
    maxOrderValue: config.maxOrderValue,
    fundamentals,
    company,
    fearGreed,
    voice,
    deskVoice,
  });
  await app.listen({ host: config.host, port: config.port });
  followedStocks = () => newsSymbols([...gateway.account().positions, ...desk.watchlists.followed()]);
  void news?.refill();
  app.log.info(ACCOUNT_LOG[mode]);

  // Run by Docker Compose: Hermes reaches the desk on its own network, with the token and routes the desk made.
  if (stack) {
    const host = await mcpAddress();
    if (!host) app.log.warn('No address of the desk found for Hermes: its MCP stays as the settings give it.');
    else if (stack.adopt(hermes, host)) app.log.info(`Hermes linked to the desk: MCP on ${host}:${MCP_PORT}, routes and token from Docker Compose.`);
    journalHermesSetup(stack, desk.coaching, onNote, Date.now);
  }
  const opened = await mcp.apply(hermes.current().mcp);
  if (opened.error) app.log.warn(`MCP for Hermes: ${opened.error}`);

  // Runs now and then every `ms`, a pass at a time: a slow broker or Hermes never stacks passes that would send the
  // same message twice. A failure, even a synchronous one, is logged and never stops the engine.
  function every(kind: keyof typeof timers, ms: number, failed: string, task: () => unknown): Promise<void> {
    let busy = false;
    const pass = async () => {
      if (busy) return;
      busy = true;
      const run = (async () => {
        try {
          await task();
        } catch (failure) {
          app.log.warn(failure, failed);
        }
      })();
      inFlight.add(run);
      await run;
      inFlight.delete(run);
      busy = false;
    };
    timers[kind].push(setInterval(pass, ms));
    return pass();
  }

  // The day's fills from every client: read again after a reconnection, so nothing missed while the engine was away.
  await every('broker', EXECUTIONS_POLL_MS, 'Executions not read', async () => {
    const now = Date.now();
    for (const fill of executions.record(await gateway.executions())) {
      if (fill.executedAt < now - FRESH_FILL_MS) continue;
      const bracket = fill.orderRef ? desk.store.order(fill.orderRef) : undefined;
      pushes.push(STREAM_EVENT.fill, fillEvent(fill, fillRole(fill, bracket, roles.roleOf(String(fill.permId)))));
    }
  });

  if (dataKeys.imported) {
    app.log.info('Data keys moved from .env to the settings: ALPACA_API_KEY_ID, ALPACA_API_SECRET_KEY and EULERPOOL_API_KEY can be removed from it.');
  }

  // The next report and ex-dividend of each stock held, from the copies kept: a stock without one is asked for in the
  // background, four requests a week at most; the day of its report, the copy is asked again for the outcome.
  const heldEvents = (): Record<string, CompanyEvents> => {
    if (!company.configured) return {};
    const today = deskDay(Date.now());
    return Object.fromEntries(
      account().positions.flatMap((position) => {
        const isin = gateway.instruments().find((i) => i.symbol === position.symbol)?.isin;
        const known = isin ? company.peek(isin) : null;
        if (!known) return [];
        if (isin && awaitsOutcome(known.data, known.fetchedAt, today)) void company.renew(isin).catch(() => undefined);
        return [[position.symbol, companyEvents(known.data, today)]];
      }),
    );
  };
  // The account watched always: each alert on the pages at once, with a sound; to the trader's webhook and by mail
  // too, when they are set.
  const check = createMonitor({
    read: () => ({ account: account(), limits: limits.current().limits, events: heldEvents() }),
    channels: () => {
      const url = webhook.url();
      const mailAccount = mail.account();
      return [
        { prefix: CHANNEL_PREFIX.page, notify: async (alert) => pushes.push(STREAM_EVENT.alert, { ...alert, at: Date.now() } satisfies DeskAlert) },
        ...(url ? [{ prefix: CHANNEL_PREFIX.webhook, notify: webhookNotifier(url), wanted: ({ key }: { key: string }) => wanted('webhook', alertKind({ key })) }] : []),
        ...(mailAccount ? [{ prefix: CHANNEL_PREFIX.mail, notify: mailNotifier(mailAccount), wanted: ({ key }: { key: string }) => wanted('mail', alertKind({ key })) }] : []),
      ];
    },
    log: alertLog,
    now: Date.now,
  });
  void every('broker', MONITOR_MS, 'Surveillance interrompue', check);
  if (mode === 'live') void every('broker', SNAPSHOT_MS, 'Live account snapshot not saved', snapshotLive);

  // Each quote checked against the price alerts waiting on its stock: one reached is told to the pages at once and
  // logged as such, then to the webhook and by mail within seconds.
  const reached = (alert: PriceAlert) => {
    pushes.push(STREAM_EVENT.priceAlert, alert);
    alertLog.record(priceAlertMessage(alert), null, Date.now());
  };
  const stopAlerts = gateway.onQuote((quote) => {
    for (const alert of desk.priceAlerts.reachedBy(quote, Date.now())) reached(alert);
  });
  // The alerts on a bar's close, judged on the chart's bars once one may have closed, told as the others are.
  const closeWatch = createCloseWatch(desk.priceAlerts, gateway);
  void every('broker', CLOSE_ALERT_MS, 'Close alerts not checked', async () => {
    for (const alert of await closeWatch(Date.now())) reached(alert);
  });
  void every('broker', SCORE_ANALYSES_MS, 'Analyses from Hermes not scored', () => scoreAnalyses(desk.analyses, (symbol) => gateway.bars(symbol, '1D')));
  // A request Hermes never answers is given up after a while and told to the pages, which would wait for ever.
  void every('desk', ANALYSIS_SWEEP_MS, 'Unanswered analyses not closed', () => {
    const at = Date.now();
    for (const stale of desk.analyses.stalePending(at - ANALYSIS_TIMEOUT_MS)) {
      const failed = desk.analyses.fail(stale.id, t('Hermes did not answer within {minutes} minutes. Ask again.', { minutes: ANALYSIS_TIMEOUT_MS / MINUTE_MS }), at);
      if (failed) pushes.push(STREAM_EVENT.analysis, failed);
    }
  });
  void every('broker', PRICE_ALERT_SEND_MS, 'Price alert not sent to the webhook', () => {
    const url = webhook.url();
    const at = Date.now();
    return url && wanted('webhook', 'price') ? sendPriceAlerts(CHANNEL_PREFIX.webhook, desk.priceAlerts, webhookNotifier(url), alertLog, at, at - PRICE_ALERT_RETRY_MS) : undefined;
  });
  void every('broker', PRICE_ALERT_SEND_MS, 'Price alert not sent by email', () => {
    const mailAccount = mail.account();
    const at = Date.now();
    return mailAccount && wanted('mail', 'price') ? sendPriceAlerts(CHANNEL_PREFIX.mail, desk.priceAlerts, mailNotifier(mailAccount), alertLog, at, at - PRICE_ALERT_RETRY_MS) : undefined;
  });

  // The account's value day by day, once the Flex query is set in the Settings view.
  void every('desk', FLEX_CHECK_MS, 'Account history not read', () => (accountHistory.due() ? accountHistory.sync() : undefined));

  // At the end of the month of observation, Hermes' coaching route is asked once for its assessment: the only message
  // that route gets, none per trade.
  void every('desk', MONITOR_MS, 'Observation review not requested', async () => {
    const target = hermes.reviewTarget();
    const last = observation.last();
    if (target && last && Date.now() >= last.until) await deliver([observationRequest(last)], hermesNotifier(target), alertLog, Date.now(), ONCE);
  });

  // The live gateway stuck on its way out (daily restart, or closed while cut from IBKR): its container restarted, said
  // in the log alone (its Hermes message removed 9 Dec. 2026).
  const watchdog = createGatewayWatchdog({
    container: config.liveContainer,
    docker,
    now: Date.now,
    onRestart: (since) => app.log.warn(`Live gateway stuck on its ${clock(since)} restart: container restarted, sign in again.`),
  });
  void every('desk', WATCHDOG_MS, 'Live gateway watchdog failed', watchdog);

  const dropBroker = () => {
    for (const timer of timers.broker) clearInterval(timer);
    stopAlerts();
    gateway.close?.();
  };
  return {
    mode,
    dropBroker,
    connected: () => gateway.account().connected,
    stop: async () => {
      snapshotLive();
      followedStocks = () => NO_STOCKS;
      stack?.onHermes(null);
      dropBroker();
      for (const timer of timers.desk) clearInterval(timer);
      await Promise.allSettled(inFlight);
      // The server's close hook closes the MCP listener too.
      await app.close();
      liveJournal?.close();
      db.close();
    },
  };
}

// The desk with no account open: its page, the settings kept apart from any account and the account switch, for the
// trader to open one (Alpaca's keys given for the Simulation, IB Gateway started for paper).
async function idle(): Promise<Running> {
  const app = buildAccountlessServer({ ...shellOptions, prefs: createPrefStore(listsDb), now: Date.now });
  await app.listen({ host: config.host, port: config.port });
  app.log.warn('No account open: the desk serves its page, where the trader opens one.');
  return { mode: null, stop: () => app.close(), dropBroker: () => undefined, connected: () => false };
}

// Whether IBKR answers on an account, as it must for the desk to open it: a connection without a stock, closed at once.
async function ibkrAnswers(asked: 'paper' | 'live'): Promise<boolean> {
  const { host, port, liveHost, livePort, clientId } = config.ibkr;
  const at = asked === 'live' ? { host: liveHost, port: livePort } : { host, port };
  const gateway = await IbkrGateway.connect({ ...at, clientId: clientId + ASKING_CLIENT, watchlist: [], quoted: new Set(), failFast: true });
  const { mode, connected } = gateway.account();
  gateway.close();
  return mode === asked && connected;
}

// Picked by the trader, the Simulation opens without Alpaca too, its stocks waiting for their prices; that is not worth
// leaving another account for.
async function checkSimulation(): Promise<void> {
  const keys = dataKeys.alpaca();
  if (!keys) throw new Error(SIM_NEEDS_KEYS);
  await checkAlpacaKeys(keys, alpacaAt.fetcher);
}

const session = createAccountSession<Prepared>({
  prepare,
  start,
  idle,
  discard,
  connected: ({ gateway }) => gateway.account().connected,
  closeSession: async (mode, signal) => {
    if (mode === 'sim') throw new Error('The Simulation has no IBKR session.');
    if (mode === 'live') {
      // At its login window it has no session to close: closed, it would only restart, under the window the page
      // opens on it, which comes up black. Its log, as IBC writes it, tells.
      if (atLoginWindow(await docker('logs', config.liveContainer).catch(() => '')) || signal?.aborted) return;
      // Restarted, never told to stop: cut from IBKR's servers (every morning from 06:26, their maintenance), the
      // gateway cannot close its API and IBC's STOP leaves it on "Shutdown progress" for good. A restart cannot
      // hang: the container is back at its login window within seconds, as after a STOP.
      await docker('restart', '-t', String(LIVE_STOP_SECONDS), config.liveContainer);
      return;
    }
    await stopGateway(config.ibcCommands.host, config.ibcCommands.paper);
  },
  ibkrAnswers,
  checkSimulation,
  now: Date.now,
  remember: (mode) => writeFileSync(choiceFile, JSON.stringify({ mode })),
  swapDelayMs: SWITCH_DELAY_MS,
  answerWithinMs: SWITCH_ANSWER_MS,
  chosenWithinMs: START_CHOSEN_MS,
  log: (failure, message) => console.error(`${message}: ${messageOf(failure)}`),
});

// At start, the account last chosen; the paper one if the live gateway is not logged in, the Simulation if paper does not
// open either, the page alone if none does: the engine always serves, the trader picks the account again from the page.
await session.open(savedChoice());
setInterval(() => {
  try {
    session.watchLive();
  } catch (failure) {
    console.error(`Live account not watched: ${messageOf(failure)}`);
  }
}, LIVE_LOOK_MS);

// systemd's stop and a Ctrl-C: the account's snapshot taken, the timers and the broker closed, within a deadline past
// which the process goes anyway (a gateway that does not answer). Without this the process died at once, mid-write.
const STOP_DEADLINE_MS = 15_000;
let stopping = false;
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    setTimeout(() => process.exit(1), STOP_DEADLINE_MS).unref();
    session.close().then(
      () => process.exit(0),
      (failure: unknown) => {
        console.error(`Desk shutdown failed: ${messageOf(failure)}`);
        process.exit(1);
      },
    );
  });
}
