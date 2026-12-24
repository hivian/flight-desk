import { createDeskVoice } from './voice/desk-voice.ts';
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { messageOf } from '../../shared/errors.ts';
import { MODE_COPY } from '../../shared/copy.ts';
import { DAY_MS, HOUR_MS, MINUTE_MS } from '../../shared/time.ts';
import { STREAM_EVENT } from '../../shared/api.ts';
import { ACCOUNT_CHOICES, LanguageSchema, type AccountChoice, type DeskAlert, type NoticeKind, type NoticePlace } from '../../shared/schemas.ts';
import { alertKind, wants } from '../../shared/notices.ts';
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
import { claimJournal } from './db/journal-owner.ts';
import { gatherLists } from './db/gather-lists.ts';
import { createDesk } from './desk.ts';
import { buildAccountlessServer, buildServer } from './server.ts';
import { createDeskAuth } from './settings/desk-auth.ts';
import { createLogoStore } from './watchlist/logos.ts';
import { createFundamentalsStore } from './fundamentals/fundamentals-store.ts';
import { createUsIsins } from './fundamentals/us-isins.ts';
import { NO_KEY } from './fundamentals/isin-cache.ts';
import { createFearGreed } from './sentiment/fear-greed.ts';
import { awaitsOutcome, companyEvents, createCompanyStore, type CompanyEvents } from './fundamentals/company.ts';
import { deskDay } from '../../shared/time.ts';
import { clock } from './monitor/alerts.ts';
import { scoreAnalyses } from './analysis/analysis-scoring.ts';
import { atLoginWindow, createGatewayWatchdog, HUNG_WHEN_PICKED_MS, LOG_SPAN, stuckRestart } from './broker/gateway-watchdog.ts';
import { hermesNotifier } from './monitor/hermes.ts';
import { analysisBrief } from './analysis/analysis-notice.ts';
import { CHANNEL_PREFIX, createMonitor, deliver, ONCE } from './monitor/monitor.ts';
import { createDevices } from './monitor/devices.ts';
import { mailNotifier } from './monitor/mail.ts';
import { createCloseWatch, createPriceAlertStore, mailPriceAlerts, tellPriceAlerts } from './monitor/price-alerts.ts';
import { createPushFeed } from './http.ts';
import { createNewsFeed, createSwitchableNews, stockNews } from './news/news-feed.ts';
import { createDataKeys } from './settings/data-keys.ts';
import { createMailSettings } from './settings/mail-settings.ts';
import { checkAnthropicKey, controlAddress, createDockerStack, ownAddress } from './settings/docker-stack.ts';
import { newsSymbols } from '../../shared/news-rules.ts';
import { createWatchlistStore, FIRST_LIST, FIRST_WATCHLIST } from './watchlist/watchlists-store.ts';
import { createRoleMemory, fillEvent, fillRole, FRESH_FILL_MS } from './trades/fill-events.ts';
import { msg, setLanguage, t } from '../../shared/i18n.ts';
import { createJournalReader, LIVE_SNAPSHOT_KEY, type AccountSnapshot } from './trades/journal-reader.ts';
import { createPrefStore, LANGUAGE_PREF } from './settings/pref-store.ts';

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
if (config.leftoverBroker) console.warn('DESK_BROKER n’est plus lu (IB Gateway toujours essayé, la Simulation sur Alpaca) : retire-le du .env.');
const auth = createDeskAuth(config.authPath, Date.now);
// Without its account, the desk is shut and the first to open it creates it.
if (!auth.required()) console.warn('Poste sans compte : ouvre-le dans ton navigateur pour le créer (ou npm run set-password).');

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
// The desk's language, kept with the page's preferences: read before anything here writes a text, the news feed and the
// accounts' failures included, whether an account opens or not. A change goes through the preferences' route.
const language = LanguageSchema.safeParse(createPrefStore(listsDb).get(LANGUAGE_PREF));
if (language.success) setLanguage(language.data);
// The stocks of the open account, its positions and lists, whose headlines all pass; none between two accounts.
const NO_STOCKS: ReadonlySet<string> = new Set();
let followedStocks = (): ReadonlySet<string> => NO_STOCKS;
// The optional sources' keys, given in the page (or taken once from .env): read at each use, so that a key given takes
// effect at once.
const dataKeys = createDataKeys(join(dirname(config.authPath), 'data-keys.json'), { alpaca: config.alpaca, eulerpool: config.eulerpoolKey });
// The SMTP account the alerts are mailed with, given in the page.
const mail = createMailSettings(join(dirname(config.authPath), 'mail.json'));
// The trader's devices that take the desk's notifications, page closed included.
const devices = createDevices(join(dirname(config.authPath), 'devices.json'), { warn: (failure) => console.warn('Notification non envoyée à un appareil', failure) });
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
      log: (message) => console.warn(`News : ${message}`),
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
const ACCOUNT_LOG: Record<AccountChoice, string> = { paper: 'Compte démo ouvert.', live: 'Compte RÉEL ouvert.', sim: 'Simulation ouverte.' };
// Runs the docker command line, both outputs together: the live gateway's container log, its restart. In a container
// (Docker Compose), the same two through the Docker API's proxy.
const dockerApi = config.dockerUrl ? createDockerApi(config.dockerUrl) : null;
const docker =
  dockerApi?.cli ??
  ((...args: string[]) =>
    new Promise<string>((resolve, reject) => execFile('docker', args, { maxBuffer: 16_000_000 }, (failure, stdout, stderr) => (failure ? reject(failure) : resolve(`${stdout}\n${stderr}`)))));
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
  // Alpaca's keys tried on its market data, read-only, before they are kept.
  dataSources: { keys: dataKeys, remakeNews: news.remake, checkAlpaca: (keys: AlpacaKeys) => checkAlpacaKeys(keys, alpacaAt.fetcher) },
  mail: { settings: mail, notifier: mailNotifier },
  devices,
  gatewayScreen: config.gatewayScreen,
  accountSwitch: { switchTo: (mode: AccountChoice) => session.switchTo(mode), logout: () => session.logout(), state: () => session.state() },
  news,
  logos,
  stack,
  checkAnthropic: checkAnthropicKey,
  webRoot: config.webRoot,
  allowedHosts: localHostnames(config.extraAllowedHosts),
};

const LIVE_NOT_CONNECTED = msg('Compte réel non connecté : choisis-le dans le menu des comptes pour ouvrir sa fenêtre IB Gateway.');
// Without a place: the page says where the keys go (below on the page with no account, Réglages › Données elsewhere).
const SIM_NEEDS_KEYS = msg('La Simulation demande les clés gratuites d’Alpaca.');

type Prepared = { mode: AccountChoice; db: Db; gateway: BrokerGateway };
const SIM_BOOK_KEY = 'sim-alpaca-book';

// Opens the account's database and its broker connection, and checks that IBKR names the account as asked: a desk
// believing it trades paper while connected to the live account is the one mistake this guards against. The Simulation
// opens SimulatedBroker on Alpaca's market, whose orders fill as its prices reach them, on its own journal.
async function prepare(mode: AccountChoice): Promise<Prepared> {
  if (mode === 'live' && !auth.required()) {
    throw new Error(t('Pose d’abord le mot de passe du poste (npm run set-password) : le compte réel ne s’ouvre pas sans.'));
  }
  const alpaca = mode === 'sim' ? dataKeys.alpaca() : null;
  if (mode === 'sim' && !alpaca) throw new Error(t(SIM_NEEDS_KEYS));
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
      const market = createAlpacaMarket({ ...alpaca, ...alpacaAt, now: Date.now, log: (line) => console.warn(`Alpaca : ${line}`), nameOf });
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
    const gateway = await IbkrGateway.connect({ ...config.ibkr, host, port, watchlist: followed, quoted: new Set(), failFast: mode === 'live' }).catch(async (failure: unknown) => {
      if (mode !== 'live') throw failure;
      // Hung on its way out (a STOP sent while it was cut from IBKR, a daily restart gone wrong): restarted now, the
      // window the page opens is its login window, not « Shutdown progress » until the watchdog's turn.
      const log = await docker('logs', '--since', LOG_SPAN, config.liveContainer).catch(() => '');
      if (stuckRestart(log, Date.now(), HUNG_WHEN_PICKED_MS) !== null) await docker('restart', '-t', String(LIVE_STOP_SECONDS), config.liveContainer).catch(() => undefined);
      throw new NeedsLogin(t(LIVE_NOT_CONNECTED));
    });
    if (gateway.account().mode !== mode) {
      const announced = gateway.account().mode;
      gateway.close();
      throw new Error(t('IBKR annonce un {announced} sur le port du {wanted} : par sécurité, rien n’est ouvert.', { announced: MODE_COPY[announced].account.toLowerCase(), wanted: MODE_COPY[mode].account.toLowerCase() }));
    }
    const refusal = claimJournal(db, mode, gateway.accountId());
    if (refusal) {
      gateway.close();
      throw new Error(refusal);
    }
    return { mode, db, gateway };
  } catch (failure) {
    db.close();
    throw failure;
  }
}

const discard = ({ db, gateway }: Prepared) => {
  gateway.close?.();
  db.close();
};

async function start({ mode, db, gateway }: Prepared): Promise<Running> {
  // The passes that need the broker stop with it on a logout; the others (Flex, Hermes' requests) run until the desk
  // closes. A closing desk waits for the passes under way before its database closes.
  const timers = { broker: [] as NodeJS.Timeout[], desk: [] as NodeJS.Timeout[] };
  const inFlight = new Set<Promise<void>>();
  // A company by its symbol, for Hermes: none for a stock without an ISIN; without the key, or when Eulerpool fails or
  // does not know the stock, why.
  const isinOf = async (symbol: string) => gateway.instruments().find((i) => i.symbol === symbol)?.isin ?? (await gateway.isinFor?.(symbol)) ?? null;
  const companyOf = async (symbol: string) => {
    if (!company.configured) throw new Error(t(NO_KEY));
    const isin = await isinOf(symbol);
    return isin ? company.get(isin) : null;
  };
  // `chartPriced`, as the chart's route says it: the stock's own closes price the ratios.
  const fundamentalsOf = async (symbol: string) => {
    if (!fundamentals.configured) throw new Error(t(NO_KEY));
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
    onMcpError: (failure) => app.log.error(failure, 'Appel MCP de Hermes en échec'),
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
    // Told to the pages at once: the analysis and its drawings appear. Its result goes to Discord too, through the
    // alert route, when the Réglages say so: the trader away from the desk reads it on the phone.
    // Drawn or posed by Hermes outside an analysis, by voice: the pages ask for the stock's drawings or alerts again.
    onDrawings: (symbol) => pushes.push(STREAM_EVENT.drawings, { symbol }),
    onPriceAlerts: (symbol) => pushes.push(STREAM_EVENT.priceAlerts, { symbol }),
    onNote: (note) => pushes.push(STREAM_EVENT.note, note),
    onAnalysis: (analysis) => {
      pushes.push(STREAM_EVENT.analysis, analysis);
      const target = desk.hermes.alertTarget();
      if (analysis.status !== 'done' || !target || !wanted('discord', 'analysis')) return;
      deliver([{ key: `analysis-done:${analysis.id}`, message: analysisBrief(analysis) }], hermesNotifier(target), desk.alertLog, Date.now(), ONCE).catch((failure: unknown) =>
        app.log.warn(failure, 'Résultat d’analyse non envoyé à Hermes'),
      );
    },
  });
  // What the trader takes away from the pages (Réglages › Notifications), read as each one leaves.
  const wanted = (place: NoticePlace, kind: NoticeKind) => wants(desk.prefs.get('notifications'), place, kind);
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
    const host = ownAddress(config.dockerUrl ? await controlAddress(new URL(config.dockerUrl).hostname) : null);
    if (!host) app.log.warn('Adresse du poste pour Hermes introuvable : son MCP reste tel que les réglages le disent.');
    else if (stack.adopt(hermes, host)) app.log.info(`Hermes relié au poste : MCP sur ${host}:${MCP_PORT}, routes et jeton de Docker Compose.`);
  }
  const opened = await mcp.apply(hermes.current().mcp);
  if (opened.error) app.log.warn(`MCP pour Hermes : ${opened.error}`);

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
  await every('broker', EXECUTIONS_POLL_MS, 'Exécutions non relevées', async () => {
    const now = Date.now();
    for (const fill of executions.record(await gateway.executions())) {
      if (fill.executedAt < now - FRESH_FILL_MS) continue;
      const bracket = fill.orderRef ? desk.store.order(fill.orderRef) : undefined;
      pushes.push(STREAM_EVENT.fill, fillEvent(fill, fillRole(fill, bracket, roles.roleOf(String(fill.permId)))));
    }
  });

  if (config.alertRouteToImport && hermes.importAlertRoute(config.alertRouteToImport)) {
    app.log.info('Route des alertes reprise du .env dans les réglages : HERMES_WEBHOOK_URL et HERMES_WEBHOOK_SECRET peuvent en être retirés.');
  }
  if (dataKeys.imported) {
    app.log.info('Clés de données reprises du .env dans les réglages : ALPACA_API_KEY_ID, ALPACA_API_SECRET_KEY et EULERPOOL_API_KEY peuvent en être retirés.');
  }

  // The alert route as set in the Réglages view, read at each send; nothing runs while it is off.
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
  // The account watched always: each alert on the pages at once, with a sound; to Discord through Hermes' alert route
  // and by mail too, when they are set.
  const check = createMonitor({
    read: () => ({ account: account(), limits: limits.current().limits, events: heldEvents() }),
    channels: () => {
      const target = hermes.alertTarget();
      const mailAccount = mail.account();
      return [
        { prefix: CHANNEL_PREFIX.page, notify: async (alert) => pushes.push(STREAM_EVENT.alert, { ...alert, at: Date.now() } satisfies DeskAlert) },
        ...(target ? [{ prefix: CHANNEL_PREFIX.hermes, notify: hermesNotifier(target), wanted: ({ key }: { key: string }) => wanted('discord', alertKind({ key })) }] : []),
        ...(mailAccount ? [{ prefix: CHANNEL_PREFIX.mail, notify: mailNotifier(mailAccount), wanted: ({ key }: { key: string }) => wanted('mail', alertKind({ key })) }] : []),
      ];
    },
    log: alertLog,
    now: Date.now,
  });
  void every('broker', MONITOR_MS, 'Surveillance interrompue', check);
  if (mode === 'live') void every('broker', SNAPSHOT_MS, 'Instantané du compte réel non enregistré', snapshotLive);

  // Each quote checked against the price alerts waiting on its stock: one reached is told to the pages at once, and to
  // Hermes' alert route within seconds.
  const stopAlerts = gateway.onQuote((quote) => {
    for (const alert of desk.priceAlerts.reachedBy(quote, Date.now())) pushes.push(STREAM_EVENT.priceAlert, alert);
  });
  // The alerts on a bar's close, judged on the chart's bars once one may have closed, told as the others are.
  const closeWatch = createCloseWatch(desk.priceAlerts, gateway);
  void every('broker', CLOSE_ALERT_MS, 'Alertes à la clôture non vérifiées', async () => {
    for (const alert of await closeWatch(Date.now())) pushes.push(STREAM_EVENT.priceAlert, alert);
  });
  void every('broker', SCORE_ANALYSES_MS, 'Analyses de Hermes non notées', () => scoreAnalyses(desk.analyses, (symbol) => gateway.bars(symbol, '1D')));
  // A request Hermes never answers is given up after a while and told to the pages, which would wait for ever.
  void every('desk', ANALYSIS_SWEEP_MS, 'Analyses sans réponse non closes', () => {
    const at = Date.now();
    for (const stale of desk.analyses.stalePending(at - ANALYSIS_TIMEOUT_MS)) {
      const failed = desk.analyses.fail(stale.id, t('Hermes n’a pas répondu en {minutes} minutes. Relance la demande.', { minutes: ANALYSIS_TIMEOUT_MS / MINUTE_MS }), at);
      if (failed) pushes.push(STREAM_EVENT.analysis, failed);
    }
  });
  void every('broker', PRICE_ALERT_SEND_MS, 'Alerte de prix non envoyée à Hermes', () => {
    const target = hermes.alertTarget();
    const at = Date.now();
    return target && wanted('discord', 'price') ? tellPriceAlerts(desk.priceAlerts, hermesNotifier(target), alertLog, at, at - PRICE_ALERT_RETRY_MS) : undefined;
  });
  void every('broker', PRICE_ALERT_SEND_MS, 'Alerte de prix non envoyée par mail', () => {
    const mailAccount = mail.account();
    const at = Date.now();
    return mailAccount && wanted('mail', 'price') ? mailPriceAlerts(desk.priceAlerts, mailNotifier(mailAccount), alertLog, at, at - PRICE_ALERT_RETRY_MS) : undefined;
  });

  // The account's value day by day, once the Flex query is set in the Réglages view.
  void every('desk', FLEX_CHECK_MS, 'Historique du compte non relevé', () => (accountHistory.due() ? accountHistory.sync() : undefined));

  // At the end of the month of observation, Hermes' coaching route is asked once for its assessment: the only message
  // that route gets, none per trade.
  void every('desk', MONITOR_MS, 'Bilan d’observation non demandé', async () => {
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
    onRestart: (since) => app.log.warn(`Passerelle réelle bloquée sur son redémarrage de ${clock(since)} : conteneur redémarré, connexion à refaire.`),
  });
  void every('desk', WATCHDOG_MS, 'Chien de garde de la passerelle réelle en échec', watchdog);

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
  app.log.warn('Aucun compte ouvert : le poste sert sa page, où le trader en ouvre un.');
  return { mode: null, stop: () => app.close(), dropBroker: () => undefined, connected: () => false };
}

const session = createAccountSession<Prepared>({
  prepare,
  start,
  idle,
  discard,
  closeSession: async (mode) => {
    if (mode === 'sim') throw new Error(t('La Simulation n’a pas de session IBKR.'));
    if (mode === 'live') {
      // At its login window it has no session to close: closed, it would only restart, under the window the page
      // opens on it, which comes up black. Its log, as IBC writes it, tells.
      if (atLoginWindow(await docker('logs', config.liveContainer).catch(() => ''))) return;
      // Restarted, never told to stop: cut from IBKR's servers (every morning from 06:26, their maintenance), the
      // gateway cannot close its API and IBC's STOP leaves it on « Shutdown progress » for good. A restart cannot
      // hang: the container is back at its login window within seconds, as after a STOP.
      await docker('restart', '-t', String(LIVE_STOP_SECONDS), config.liveContainer);
      return;
    }
    await stopGateway(config.ibcCommands.host, config.ibcCommands.paper);
  },
  remember: (mode) => writeFileSync(choiceFile, JSON.stringify({ mode })),
  swapDelayMs: SWITCH_DELAY_MS,
  answerWithinMs: SWITCH_ANSWER_MS,
  chosenWithinMs: START_CHOSEN_MS,
  log: (failure, message) => console.error(`${message} : ${messageOf(failure)}`),
});

// At start, the account last chosen; the paper one if the live gateway is not logged in, the Simulation if paper does not
// open either, the page alone if none does: the engine always serves, the trader picks the account again from the page.
await session.open(savedChoice());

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
        console.error(`Arrêt du poste en échec : ${messageOf(failure)}`);
        process.exit(1);
      },
    );
  });
}
