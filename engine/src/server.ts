import { existsSync } from 'node:fs';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyRequest } from 'fastify';
import { AccountSwitch, DataKeysChange, DeskAccountChange, DeviceInput, HermesKeysChange, IbkrLoginChange, LoginRequest, LoginWindow, MailSettingsChange, SetupRequest, StreamShown, WebhookChange, type ApiErrorBody, type SessionState, accountChoice, type AccountChoice, type LiveOutage, type LoginState } from '../../shared/schemas.ts';
import { API } from '../../shared/api.ts';
import type { LoginResult, LogoutResult, SwitchResult, SwitchState } from './account-session.ts';
import { registerAccountHistoryRoutes } from './account-history/account-history-routes.ts';
import { registerGatewayScreen, type GatewayScreen } from './broker/gateway-screen.ts';
import { barsLiveFeed, registerMarketRoutes } from './broker/market-routes.ts';
import { createQuoteFeed } from './broker/quote-feed.ts';
import { createQuoteInterest } from './broker/quote-interest.ts';
import { registerCoachingRoutes } from './coaching/coaching-routes.ts';
import type { Desk } from './desk.ts';
import { registerAnalysisRoutes } from './analysis/analysis-routes.ts';
import { registerDrawingRoutes } from './drawings/drawing-routes.ts';
import { registerDrawingSetRoutes } from './drawings/drawing-set-routes.ts';
import { registerPriceAlertRoutes } from './monitor/price-alert-routes.ts';
import { registerFortuneoRoutes } from './fortuneo/fortuneo-routes.ts';
import { BEHIND_FAILED, INVALID_REQUEST, parsed, streamEvents, type LiveFeed } from './http.ts';
import { cookieValue, SESSION_COOKIE, SESSION_MS, type DeskAuth } from './settings/desk-auth.ts';
import type { DataKeys } from './settings/data-keys.ts';
import type { DockerStack } from './settings/docker-stack.ts';
import { deviceLabel, type Devices } from './monitor/devices.ts';
import type { MailSettings } from './settings/mail-settings.ts';
import type { WebhookSettings } from './settings/webhook-settings.ts';
import { messageOf } from '../../shared/errors.ts';
import { titled } from './monitor/alerts.ts';
import type { Notify } from './monitor/hermes.ts';
import { newsLiveFeed, type NewsFeed } from './news/news-feed.ts';
import type { LogoStore } from './watchlist/logos.ts';
import type { FundamentalsStore } from './fundamentals/fundamentals-store.ts';
import type { CompanyStore } from './fundamentals/company.ts';
import type { FearGreedSource } from './sentiment/fear-greed.ts';
import { registerHermesRoutes } from './settings/hermes-routes.ts';
import { registerPrefRoutes } from './settings/pref-routes.ts';
import type { PrefStore } from './settings/pref-store.ts';
import { registerTradeRoutes } from './trades/trade-routes.ts';
import { registerVoiceRoutes, type VoiceConfig } from './voice/voice-routes.ts';
import type { DeskVoice } from './voice/desk-voice.ts';
import { registerLabRoutes } from './lab/lab-routes.ts';
import { registerTradingRoutes } from './trading/trading-routes.ts';
import { registerWatchlistRoutes } from './watchlist/watchlist-routes.ts';
import { t } from '../../shared/text.ts';
import { DAY_MS, deskTimeZone } from '../../shared/time.ts';
// A stock's logo rarely changes: a week in the browser's cache.
const NO_LOGIN_TO_TRY = 'No failed login to try again.';
const LOGO_CACHE_S = (7 * DAY_MS) / 1000;

// What the desk serves with an account open or none: who may call it, the session, the settings kept apart from any
// account, the account switch, the page.
type ShellOptions = {
  allowedHosts: ReadonlySet<string>;
  // The desk's account; without it every route is open, as in the tests. The engine always passes it: while the
  // account does not exist, every route but the session's and the setup's is shut.
  auth?: DeskAuth;
  // The optional data sources' keys given in the page, and the news feed made again when Alpaca's change; absent in
  // the tests of the other routes. checkAlpaca: Alpaca's keys tried on its market data before they are kept.
  dataSources?: { keys: DataKeys; remakeNews: () => void; checkAlpaca?: (keys: { key: string; secret: string }) => Promise<void>; checkEulerpool?: (key: string) => Promise<void> } | null;
  // The SMTP account the alerts are mailed with, given in the page, and how a mail is sent; absent in the tests of the
  // other routes.
  mail?: { settings: MailSettings; notifier: (account: MailSettingsChange) => Notify } | null;
  // The trader's webhook, given in the page, and how a message is posted to it; absent in the tests of the other routes.
  webhook?: { settings: WebhookSettings; notifier: (url: string) => Notify } | null;
  // The devices that take the desk's notifications; absent in the tests of the other routes.
  devices?: Devices | null;
  // The desk run whole by Docker Compose: the IBKR login and Hermes' keys given in the page; absent otherwise.
  stack?: DockerStack | null;
  // The Claude key tried on Anthropic before it is kept.
  checkAnthropic?: (key: string) => Promise<void>;
  // IB Gateway's window, relayed for the IBKR login; absent in the tests.
  gatewayScreen?: GatewayScreen;
  // The most one order may commit (DESK_MAX_ORDER_VALUE); unset, no cap.
  maxOrderValue?: number | null;
  // Switches the account the desk trades, answers the live one's login window, or closes its IBKR session; absent in the
  // tests.
  accountSwitch?: {
    switchTo: (mode: AccountChoice, stay?: boolean) => Promise<SwitchResult>;
    askLive: (window: string) => Promise<LoginResult>;
    giveUpLive: (window: string) => void;
    // What the live gateway's window waits for, read in its log at each call.
    loginState: () => Promise<LoginState>;
    logout: () => Promise<LogoutResult>;
    state: () => SwitchState;
  };
  // The live account cut off from IBKR, told to the pages with the account; absent in the tests.
  liveOutage?: { state: () => LiveOutage; watch: (watcher: () => void) => () => void };
  // Alpaca's headlines for the news tab; absent without Alpaca keys and in the tests.
  news?: NewsFeed | null;
  // Companies' logos for the lists, kept on disk; absent in the tests, the lists then show initials.
  logos?: LogoStore | null;
  logger?: boolean;
  webRoot?: string;
};

type ServerOptions = Desk &
  ShellOptions & {
  // The stocks' fundamentals for the chart; absent in the tests and without Eulerpool's key.
  fundamentals?: FundamentalsStore | null;
  company?: CompanyStore | null;
  // The crypto Fear & Greed Index for the chart; absent in the tests.
  fearGreed?: FearGreedSource | null;
  // What the engine pushes to the pages as it comes, the fills read and the price alerts reached; absent in the tests.
  pushes?: LiveFeed | null;
  // The spoken conversation with Hermes; absent in the tests.
  voice?: VoiceConfig | null;
  // The page talking with Hermes, told what he hears and does; none in the tests of the other routes.
  deskVoice?: DeskVoice | null;
};

const SCREEN_NEEDS_PASSWORD = 'Set the desk’s password first (npm run set-password): the IB Gateway window does not open without it.';
const INTERNAL_ERROR = 'Internal engine error.';
const FORBIDDEN_ORIGIN = 'Request origin refused.';
const LOGIN_REQUIRED = 'Desk login required.';
const ACCOUNT_FIRST = "Create the desk's account first.";
const ACCOUNT_EXISTS = 'The desk’s account already exists: log in.';
const NO_SESSION = 'No IBKR session to close.';
const tooMany = (retryInMs: number) => t('Too many attempts: try again in {seconds} s.', { seconds: Math.ceil(retryInMs / 1000) });
// Scripts and styles from the desk alone; nothing may frame it, so no other page can click its buttons.
// Images: the desk's, the chart's own (data:) and its capture shown before it is saved (blob:).
const CSP = "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
const API_PREFIX = '/api/';
// Secure when the desk is reached over HTTPS (a tunnel or a proxy in front says so): the cookie then never travels in
// clear. Over plain http on the machine itself it could not be set at all with it.
const overHttps = (request: FastifyRequest) => request.protocol === 'https' || request.headers['x-forwarded-proto'] === 'https';
const sessionCookie = (request: FastifyRequest, token: string, maxAgeMs: number) =>
  `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeMs / 1000}${overHttps(request) ? '; Secure' : ''}`;

const hostnameOf = (url: string) => {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
};

// Who may call the desk (origin, password, session), and what it serves whether an account is open or not; `mode`, the
// account open, null while none is.
function shell({ logger = true, allowedHosts, auth, dataSources = null, mail = null, webhook = null, devices = null, stack = null, checkAnthropic, gatewayScreen, accountSwitch, news = null, logos = null }: ShellOptions, mode: () => AccountChoice | null) {
  // Closing cuts the page's open streams (quotes, bars, account): waiting for them would hold an account switch forever.
  const app = Fastify({ logger, forceCloseConnections: true });

  app.addHook('onRequest', async (request, reply) => {
    const origin = request.headers.origin;
    const trusted = allowedHosts.has(request.hostname) && (!origin || allowedHosts.has(hostnameOf(origin) ?? ''));
    if (!trusted) return reply.code(403).send({ error: FORBIDDEN_ORIGIN } satisfies ApiErrorBody);
  });

  // Every route of the API but the session's and the setup's needs a session; none opens before the account exists.
  const sessionOf = (request: FastifyRequest) => cookieValue(request.headers.cookie, SESSION_COOKIE);
  const ownPath = (url: string) => [API.session, API.setup].includes(url.split('?')[0] as typeof API.session);
  app.addHook('onRequest', async (request, reply) => {
    if (!auth || !request.url.startsWith(API_PREFIX) || ownPath(request.url)) return;
    if (!auth.required()) return reply.code(401).send({ error: ACCOUNT_FIRST } satisfies ApiErrorBody);
    const token = sessionOf(request);
    if (!token || !auth.valid(token)) return reply.code(401).send({ error: LOGIN_REQUIRED } satisfies ApiErrorBody);
    // In use: renewed, with the cookie, before it ends.
    if (auth.renew(token)) reply.header('set-cookie', sessionCookie(request, token, SESSION_MS));
  });
  // The live account's login window opens only on a desk with a password: without one, anyone reaching the desk would
  // reach the IBKR login of the real money.
  app.addHook('onRequest', async (request, reply) => {
    if (!request.url.startsWith(API.gatewayScreen) || auth?.required()) return;
    return reply.code(403).send({ error: SCREEN_NEEDS_PASSWORD } satisfies ApiErrorBody);
  });
  app.addHook('onSend', async (_request, reply) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('x-frame-options', 'DENY');
    reply.header('referrer-policy', 'no-referrer');
    // A route that set its own policy keeps it: a logo's is stricter, a sandbox.
    if (!reply.hasHeader('content-security-policy')) reply.header('content-security-policy', CSP);
  });

  app.get(API.session, async (request): Promise<SessionState> => {
    if (auth && !auth.required()) return { required: true, authenticated: false, setup: true };
    const authenticated = !auth || auth.valid(sessionOf(request));
    return {
      required: auth !== undefined,
      authenticated,
      ...(authenticated ? { name: auth?.name() ?? null, mode: mode(), timeZone: deskTimeZone, alpacaKeys: dataSources?.keys.alpaca() != null, ...accountSwitch?.state() } : {}),
    };
  });
  // The optional data sources: their state, and their keys given or taken off; the news feed made again at once, the
  // fundamentals read the key at each call.
  if (dataSources) {
    const status = () => dataSources.keys.status(news?.state() ?? { state: 'off', problem: null, items: [] });
    app.get(API.dataSettings, async () => status());
    app.put(API.dataSettings, async (request, reply) => {
      const body = DataKeysChange.safeParse(request.body);
      if (!body.success) return reply.code(400).send({ error: body.error.issues[0]?.message ?? INVALID_REQUEST });
      // The keys tried first, read-only: one refused is never kept.
      try {
        if (body.data.alpaca) await dataSources.checkAlpaca?.(body.data.alpaca);
        if (body.data.eulerpool) await dataSources.checkEulerpool?.(body.data.eulerpool);
      } catch (failure) {
        return reply.code(422).send({ error: messageOf(failure) } satisfies ApiErrorBody);
      }
      if (dataSources.keys.change(body.data).news) dataSources.remakeNews();
      return status();
    });
  }
  // The SMTP account of the alerts by mail: given, taken off, tried with a mail; its password never sent back.
  if (mail) {
    app.get(API.mailSettings, async () => mail.settings.status());
    app.put(API.mailSettings, async (request, reply) => {
      const body = MailSettingsChange.safeParse(request.body);
      if (!body.success) return reply.code(400).send({ error: body.error.issues[0]?.message ?? INVALID_REQUEST });
      mail.settings.change(body.data);
      return mail.settings.status();
    });
    app.delete(API.mailSettings, async () => {
      mail.settings.change(null);
      return mail.settings.status();
    });
    app.post(API.mailTest, async (_request, reply) => {
      const account = mail.settings.account();
      if (!account) return reply.code(409).send({ error: 'No email account saved.' });
      try {
        await mail.notifier(account)({ key: 'mail-test', message: titled('Flight Desk: test email', "The desk's alerts will come like this.") });
        return reply.code(204).send();
      } catch (failure) {
        return reply.code(BEHIND_FAILED).send({ error: t('Email not sent: {error}', { error: messageOf(failure) }) });
      }
    });
  }
  // The trader's webhook: kept once a first message has reached it; taken off.
  if (webhook) {
    app.get(API.webhookSettings, async () => webhook.settings.status());
    app.put(API.webhookSettings, async (request, reply) => {
      const body = WebhookChange.safeParse(request.body);
      if (!body.success) return reply.code(400).send({ error: body.error.issues[0]?.message ?? INVALID_REQUEST });
      try {
        await webhook.notifier(body.data.url)({ key: 'webhook-hello', message: titled('Flight Desk is connected', 'What you tick under Webhook in Settings › Notifications arrives here.') });
      } catch (failure) {
        return reply.code(422).send({ error: messageOf(failure) } satisfies ApiErrorBody);
      }
      webhook.settings.change(body.data.url);
      return webhook.settings.status();
    });
    app.delete(API.webhookSettings, async () => {
      webhook.settings.change(null);
      return webhook.settings.status();
    });
  }
  // The devices that take the desk's notifications: this browser signed up, told so at once; one taken off.
  if (devices) {
    app.get(API.devices, async () => devices.status());
    app.post(API.devices, async (request, reply) => {
      const body = DeviceInput.safeParse(request.body);
      if (!body.success) return reply.code(400).send({ error: body.error.issues[0]?.message ?? INVALID_REQUEST });
      try {
        return await devices.add(body.data, deviceLabel(request.headers['user-agent'] ?? ''));
      } catch (failure) {
        return reply.code(BEHIND_FAILED).send({ error: t('Notification not sent: {error}', { error: messageOf(failure) }) });
      }
    });
    app.delete<{ Params: { id: string } }>(`${API.devices}/:id`, async ({ params }) => {
      devices.remove(params.id);
      return devices.status();
    });
  }
  // Run by Docker Compose: the paper account's IBKR login and Hermes' keys, given or changed, never sent back.
  if (stack) {
    app.get(API.stackSettings, async () => {
      await stack.recheckIbkr();
      return stack.status();
    });
    app.post(API.stackIbkr, async (_request, reply) => (stack.retryIbkr() ? stack.status() : reply.code(409).send({ error: NO_LOGIN_TO_TRY } satisfies ApiErrorBody)));
    app.delete(API.stackIbkr, async (_request, reply) => {
      try {
        await stack.forgetIbkr();
      } catch (failure) {
        return reply.code(BEHIND_FAILED).send({ error: messageOf(failure) } satisfies ApiErrorBody);
      }
      return stack.status();
    });
    app.put(API.stackIbkr, async (request, reply) => {
      const body = IbkrLoginChange.safeParse(request.body);
      if (!body.success) return reply.code(400).send({ error: body.error.issues[0]?.message ?? INVALID_REQUEST });
      stack.setIbkr(body.data);
      return stack.status();
    });
    app.put(API.stackHermes, async (request, reply) => {
      const body = HermesKeysChange.safeParse(request.body);
      if (!body.success) return reply.code(400).send({ error: body.error.issues[0]?.message ?? INVALID_REQUEST });
      try {
        await checkAnthropic?.(body.data.anthropicKey);
      } catch (failure) {
        return reply.code(422).send({ error: messageOf(failure) } satisfies ApiErrorBody);
      }
      stack.setHermes(body.data);
      return stack.status();
    });
  }
  // The first to open a desk without its account creates it; then no one else can.
  app.post(API.setup, async (request, reply) => {
    if (!auth) return reply.code(404).send({ error: INVALID_REQUEST });
    if (auth.required()) return reply.code(409).send({ error: ACCOUNT_EXISTS });
    const body = SetupRequest.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: body.error.issues[0]?.message ?? INVALID_REQUEST });
    const created = auth.create(body.data.name, body.data.password);
    if (created.kind === 'exists') return reply.code(409).send({ error: ACCOUNT_EXISTS });
    request.log.info({ name: body.data.name }, 'Desk account created from the browser');
    reply.header('set-cookie', sessionCookie(request, created.token, SESSION_MS));
    return reply.code(204).send();
  });
  app.put(API.deskAccount, async (request, reply) => {
    const body = parsed(DeskAccountChange, request.body, reply);
    if (!body) return reply;
    if (!auth) return reply.code(404).send({ error: INVALID_REQUEST });
    const { name, password, current = '' } = body;
    if (!password) {
      auth.rename(name);
      return reply.code(204).send();
    }
    // Tried as a login is, with its lock against guessing; not a 401, which would send the page to the login screen.
    const tried = auth.login(current, request.ip);
    if (tried.kind === 'locked') return reply.code(429).send({ error: tooMany(tried.retryInMs) });
    if (tried.kind === 'wrong') return reply.code(422).send({ error: 'Wrong current password.' });
    reply.header('set-cookie', sessionCookie(request, auth.replace(name, password), SESSION_MS));
    return reply.code(204).send();
  });
  app.post(API.session, async (request, reply) => {
    // Refused in a word: the schema's own messages are not the trader's words.
    const body = LoginRequest.safeParse(request.body);
    if (!body.success || !auth) return reply.code(400).send({ error: INVALID_REQUEST });
    const result = auth.login(body.data.password, request.ip);
    if (result.kind === 'locked') return reply.code(429).send({ error: tooMany(result.retryInMs) });
    if (result.kind === 'wrong') return reply.code(401).send({ error: 'Wrong password.' });
    reply.header('set-cookie', sessionCookie(request, result.token, SESSION_MS));
    return reply.code(204).send();
  });
  app.delete(API.session, async (request, reply) => {
    auth?.logout(sessionOf(request));
    reply.header('set-cookie', sessionCookie(request, '', 0));
    return reply.code(204).send();
  });

  app.setErrorHandler((error: { statusCode?: number; message: string }, request, reply) => {
    request.log.error(error);
    const status = error.statusCode !== undefined && error.statusCode < 500 ? error.statusCode : 500;
    return reply.code(status).send({ error: status < 500 ? INVALID_REQUEST : INTERNAL_ERROR } satisfies ApiErrorBody);
  });

  // Live trading asks for an explicit yes in the request itself, not only in the page.
  app.post(API.accountSwitch, async (request, reply) => {
    const body = AccountSwitch.safeParse(request.body);
    if (!body.success || !accountSwitch) return reply.code(400).send({ error: INVALID_REQUEST });
    if (body.data.mode === 'live' && body.data.confirmLive !== true) return reply.code(400).send({ error: 'The live account needs an explicit confirmation.' });
    const result = await accountSwitch.switchTo(body.data.mode, body.data.stay);
    return 'error' in result ? reply.code(409).send(result) : reply.code(202).send(result);
  });
  // Asked by the page before it types anything in the login window: a log out of reach is a step not known, never the last one.
  app.get(API.liveLogin, async (request, reply) => {
    if (!accountSwitch) return reply.code(400).send({ error: INVALID_REQUEST });
    return accountSwitch.loginState().catch((failure: unknown): LoginState => {
      request.log.warn(failure, 'Live gateway log not read: the step of its login is not known');
      return { step: null, mark: '' };
    });
  });
  app.post(`${API.liveLogin}/:window`, async (request, reply) => {
    const params = LoginWindow.safeParse(request.params);
    if (!params.success || !accountSwitch) return reply.code(400).send({ error: INVALID_REQUEST });
    const result = await accountSwitch.askLive(params.data.window);
    return 'error' in result ? reply.code(409).send(result) : reply.send(result);
  });
  app.delete(`${API.liveLogin}/:window`, async (request, reply) => {
    const params = LoginWindow.safeParse(request.params);
    if (!params.success || !accountSwitch) return reply.code(400).send({ error: INVALID_REQUEST });
    accountSwitch.giveUpLive(params.data.window);
    return reply.code(204).send();
  });
  app.post(API.accountLogout, async (_request, reply) => {
    if (!accountSwitch) return reply.code(409).send({ error: NO_SESSION });
    const result = await accountSwitch.logout();
    return 'error' in result ? reply.code(409).send(result) : reply.code(202).send(result);
  });
  if (gatewayScreen) app.register((scope) => registerGatewayScreen(scope, gatewayScreen));
  // An SVG logo is a document: served from the desk's origin, it may run nothing, alone or opened by its address.
  app.get<{ Params: { symbol: string }; Querystring: { exchange?: string } }>(`${API.logos}/:symbol`, async (request, reply) => {
    const logo = logos && (await logos(request.params.symbol, request.query.exchange ?? ''));
    if (!logo) return reply.code(404).send({ error: 'No logo.' });
    return reply
      .header('content-type', logo.type)
      .header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox")
      .header('x-content-type-options', 'nosniff')
      .header('cache-control', `private, max-age=${LOGO_CACHE_S}`)
      .send(logo.body);
  });
  return app;
}

// The page, its routes unknown to the API answered as such.
function servePage(app: ReturnType<typeof shell>, webRoot: string | undefined) {
  if (webRoot && existsSync(webRoot)) {
    app.register(fastifyStatic, { root: webRoot });
    app.setNotFoundHandler((request, reply) =>
      request.url.startsWith(API_PREFIX) ? reply.code(404).send({ error: 'Unknown route.' }) : reply.sendFile('index.html'),
    );
  } else if (webRoot) {
    app.log.warn(`Page not served: ${webRoot} not found (run npm run build).`);
  }
}

// The desk with no account open (no keys for the Simulation, no IBKR gateway answering): the page, its settings kept
// apart from any account, and the account switch, for the trader to open one.
export function buildAccountlessServer({ prefs, now, ...options }: ShellOptions & { prefs: PrefStore; now: () => number }) {
  const app = shell(options, () => null);
  registerPrefRoutes(app, { prefs, now });
  servePage(app, options.webRoot);
  return app;
}

// The desk's API and its page, on the account open: the shell, then each part's routes.
export function buildServer({ maxOrderValue = null, fundamentals = null, company = null, fearGreed = null, pushes = null, voice = null, deskVoice = null, allowedHosts, auth, dataSources, mail, webhook, devices, stack, checkAnthropic, gatewayScreen, accountSwitch, liveOutage, news = null, logos, logger, webRoot, ...desk }: ServerOptions) {
  const app = shell({ allowedHosts, auth, dataSources, mail, webhook, devices, stack, checkAnthropic, gatewayScreen, accountSwitch, news, logos, logger, webRoot }, () => accountChoice(desk.gateway.account()));
  const quotes = createQuoteFeed(desk.gateway);
  const interest = createQuoteInterest(desk.gateway, {
    alerted: () => desk.priceAlerts.followed().map((item) => item.symbol),
    listed: (id) => desk.watchlists.all().find((list) => list.id === id)?.symbols ?? [],
  });
  // A list or a price alert changed: the stocks quoted read again.
  app.addHook('onResponse', async (request) => {
    if (request.method !== 'GET') interest.changed();
  });
  // The pages watching the account: the broker pushes its own changes, the engine's own state is pushed from here.
  const accountWatchers = new Set<() => void>();
  const accountChanged = () => {
    for (const watcher of accountWatchers) watcher();
  };
  const unwatchOutage = liveOutage?.watch(accountChanged);
  app.addHook('onClose', async () => {
    unwatchOutage?.();
    interest.close();
    quotes.close();
    await desk.close();
  });

  registerMarketRoutes(app, { gateway: desk.gateway, fundamentals, company, fearGreed });
  const quotesFeed = registerWatchlistRoutes(app, { ...desk, quotes });
  registerDrawingRoutes(app, desk);
  registerDrawingSetRoutes(app, desk);
  registerAnalysisRoutes(app, desk);
  registerPriceAlertRoutes(app, desk);
  registerFortuneoRoutes(app, desk);
  registerPrefRoutes(app, desk);
  registerTradeRoutes(app, desk);
  const accountFeed = registerTradingRoutes(app, { ...desk, quotes, maxOrderValue, accountWatchers, accountChanged, liveOutage: liveOutage?.state });
  const journalReadFeed = registerCoachingRoutes(app, desk);
  registerHermesRoutes(app, desk);
  registerAccountHistoryRoutes(app, desk.accountHistory);
  if (desk.labOn) registerLabRoutes(app, desk);
  registerVoiceRoutes(app, { voice, screen: desk.screen, record: desk.record, now: desk.now, deskVoice });

  // One stream a page for the account, the quotes, the news and the bars of the chart on screen: each a stream of its own,
  // a page held four of the six connections a browser keeps to the desk, and a second tab waited for one, stuck on its
  // loading.
  const feeds = [accountFeed, quotesFeed, journalReadFeed, newsLiveFeed(news), ...(pushes ? [pushes] : [])];
  app.get(API.liveStream, (request, reply) =>
    streamEvents(request, reply, (send) => {
      const bars = barsLiveFeed(desk.gateway, request.query);
      const shown = StreamShown.safeParse(request.query);
      const unshow = interest.open(shown.success ? { chart: shown.data.symbol, list: shown.data.list } : {});
      const stops = [...feeds, ...(bars ? [bars] : [])].map((feed) => feed(send));
      return () => {
        unshow();
        for (const stop of stops) stop();
      };
    }),
  );

  servePage(app, webRoot);
  return app;
}
