/// <reference lib="dom" />
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type BrowserContext, type BrowserContextOptions, type Locator, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { API } from '../../shared/api.ts';
import type { AccountChoice, LimitConfig } from '../../shared/schemas.ts';
import { createAccountSession, NeedsLogin, type LoginResult, type LogoutResult, type Running, type SwitchResult, type SwitchState } from './account-session.ts';
import { checkAlpacaKeys } from './broker/alpaca-market.ts';
import { atLoginWindow, loginState } from './broker/gateway-watchdog.ts';
import { TRADER_BROWSER, mantraRead } from './browser-fixtures.ts';
import { openDatabase } from './db/database.ts';
import { createDesk } from './desk.ts';
import { webhookNotifier } from './monitor/webhook.ts';
import { createSwitchableNews, type NewsFeed } from './news/news-feed.ts';
import { checkEulerpoolKey } from './fundamentals/eulerpool.ts';
import { buildAccountlessServer, buildServer } from './server.ts';
import { createDataKeys } from './settings/data-keys.ts';
import { createDeskAuth } from './settings/desk-auth.ts';
import { checkAnthropicKey, createDockerStack, journalHermesSetup } from './settings/docker-stack.ts';
import { createPrefStore } from './settings/pref-store.ts';
import { createWebhookSettings } from './settings/webhook-settings.ts';
import { ScriptedBroker } from './test-fixtures.ts';

// A new desk's first opening, in a real browser, on the tests' broker and with no network: the welcome, the account,
// Alpaca's keys, the broker, the limits, the optional sources, then the desk; the fundamental analysis shown without Eulerpool's key
// and leading to it; a second browser asked for the password. Run with
// `npm run test:e2e`; E2E_SHOTS=<folder> keeps a screenshot of each step.
const RUN = process.env.E2E_TESTS === '1';
const WEB_ROOT = fileURLToPath(new URL('../../dist/web', import.meta.url));
const SHOTS = process.env.E2E_SHOTS;
const VIEWPORT = { width: 1440, height: 900 };
const STEP_TIMEOUT_MS = 10_000;
const ALPACA = { key: 'PKTESTKEY0001', secret: 'secretsecret0001' };
const EULERPOOL = 'eulerpool-key-0001';
const CLAUDE = 'sk-ant-api03-theright-key-0001';
const RIGHT_HOOK = 'https://chat.example.org/right';
const NO_GATEWAY = 'IB Gateway is not answering.';
const ENGINE_DOWN = 'The engine is not answering.';
// IB Gateway's screen, and the window it shows there.
const GATEWAY = { width: 1024, height: 768, window: { left: 116, top: 78, width: 790, height: 610 }, ok: { left: 462, top: 400, width: 100, height: 34 } };

// A news feed that connects nowhere: live as soon as made, with nothing in it.
const quietFeed = () =>
  ({ state: () => ({ state: 'live', problem: null, items: [] }), refill: async () => undefined, watch: () => () => true, close: () => undefined }) as unknown as NewsFeed;

describe.skipIf(!RUN)('a new desk’s first opening', { timeout: 90_000 }, () => {
  let browser: Browser;
  let context: BrowserContext;
  let page: Page;
  let app: ReturnType<typeof buildServer>;
  let dir = '';

  const shot = async (name: string) => {
    if (!SHOTS) return;
    mkdirSync(SHOTS, { recursive: true });
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(SHOTS, `onboarding-${name}.png`) });
  };
  // What the trader's channel received, its chat answering 404 to a wrong address.
  let channel: string[] = [];
  // The desk as the engine starts it on a machine of its own: no account yet.
  const serve = async () => {
    dir = mkdtempSync(join(tmpdir(), 'desk-onboarding-'));
    channel = [];
    const broker = new ScriptedBroker({ now: Date.now });
    // The account the trader picks: the tests' broker tells it as the engine would once switched.
    let chosen: AccountChoice = 'paper';
    const account = broker.account.bind(broker);
    broker.account = () => ({ ...account(), simulated: chosen === 'sim' });
    const keys = createDataKeys(join(dir, 'data-keys.json'), { alpaca: null, eulerpool: null });
    const news = createSwitchableNews(() => keys.alpaca() && quietFeed());
    const desk = createDesk(openDatabase(':memory:'), broker, Date.now, { fundamentalsReady: () => keys.eulerpool() !== null });
    app = buildServer({
      ...desk,
      auth: createDeskAuth(join(dir, 'desk-auth.json'), Date.now),
      news,
      // Alpaca as it answers keys: the wrong secret refused.
      dataSources: {
        keys,
        remakeNews: news.remake,
        checkAlpaca: async (given) => {
          if (given.secret !== ALPACA.secret) throw new Error('Alpaca refuses these keys: check the Key ID and the Secret Key.');
        },
      },
      accountSwitch: {
        switchTo: async (mode) => {
          chosen = mode;
          return { switching: mode };
        },
        askLive: async () => ({ ready: true }),
        giveUpLive: () => undefined,
        loginState: async () => loginState(AT_LOGIN),
        logout: async () => ({ error: 'none' }),
        state: () => ({ switching: null, failure: null }),
      },
      webhook: {
        settings: createWebhookSettings(join(dir, 'webhook.json')),
        notifier: (address) =>
          webhookNotifier(address, async (_, init) => {
            if (address.endsWith('/wrong')) return new Response(null, { status: 404 });
            channel.push(init!.body as string);
            return new Response(null, { status: 204 });
          }),
      },
      allowedHosts: new Set(['127.0.0.1']),
      logger: false,
      webRoot: WEB_ROOT,
    });
    return app.listen({ host: '127.0.0.1', port: 0 });
  };
  const open = async (url: string, device: BrowserContextOptions = { viewport: VIEWPORT }) => {
    context = await browser.newContext({ ...device, ...TRADER_BROWSER });
    page = await context.newPage();
    page.setDefaultTimeout(STEP_TIMEOUT_MS);
    await mantraRead(page);
    await page.goto(url);
  };
  const step = (name: string) => page.getByRole('region', { name });

  beforeAll(async () => {
    if (!existsSync(`${WEB_ROOT}/index.html`)) throw new Error(`No page on ${WEB_ROOT}: run npm run build.`);
    browser = await chromium.launch();
  });
  afterAll(() => browser?.close());
  afterEach(async () => {
    await context?.close();
    await app?.close();
    vnc?.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  // The live gateway, made up: its windows as its VNC server draws them (RFB 3.8, no password), the keys that reach each,
  // and the lines IBC writes of them, as read on the real one (25 and 28 Dec. 2026). A key goes to the window in front,
  // whatever the page thinks is there.
  let vnc: Server | undefined;
  const drawGateway = async ({ code = '', restartMs = 1500 } = {}) => {
    const bytes = (...numbers: [size: 1 | 2 | 4, value: number][]) => Buffer.concat(numbers.map(([size, value]) => { const each = Buffer.alloc(size); each.writeUIntBE(value, 0, size); return each; }));
    type Shape = { left: number; top: number; width: number; height: number };
    const { width, height } = GATEWAY;
    const [grey, white, blue] = [0x80808000, 0xffffff00, 0x2050a000];
    const box = (colour: number, { left, top, width: wide, height: high }: Shape) => bytes([4, colour], [2, left], [2, top], [2, wide], [2, high]);
    // The login window and its two fields, the code's and its one, IB Gateway's message, and none while it restarts.
    const LOOK = {
      login: [box(grey, GATEWAY.window), box(white, { left: 360, top: 300, width: 300, height: 36 }), box(white, { left: 360, top: 360, width: 300, height: 36 }), box(blue, { left: 360, top: 430, width: 300, height: 44 })],
      code: [box(grey, { left: 312, top: 234, width: 400, height: 300 }), box(white, { left: 352, top: 340, width: 320, height: 40 }), box(blue, { left: 352, top: 410, width: 120, height: 40 })],
      message: [box(grey, { left: 332, top: 314, width: 360, height: 140 }), box(blue, GATEWAY.ok)],
      none: [],
    };
    const lines: string[] = [];
    const ibc = (...said: string[]) => void lines.push(...said.map((line) => `${new Date().toISOString().replace('T', ' ').replace('.', ':').slice(0, 23)} IBC: ${line}`));
    const viewers = new Set<{ show: () => void; cut: () => void }>();
    const received: Record<keyof typeof LOOK, string> = { login: '', code: '', message: '', none: '' };
    let fields = ['', ''];
    let at = 0;
    let selected = false;
    const front = (window: keyof typeof LOOK) => {
      gateway.window = window;
      [fields, at, selected] = [['an old username', ''], 0, false];
      for (const viewer of viewers) viewer.show();
    };
    const factor = (event: string) => ibc(`detected dialog entitled: Second Factor Authentication; event=${event}`);
    const gateway = {
      port: 0,
      window: 'login' as keyof typeof LOOK,
      received,
      login: { user: 'ada42', secret: 'the password' },
      log: () => lines.join('\n'),
      onLogin: () => undefined as void,
      cut: () => viewers.forEach((viewer) => viewer.cut()),
      // Its log out of reach, or saying nothing of a login.
      forget: () => void lines.splice(0),
      start: () => {
        ibc('Starting Gateway', 'Login dialog WINDOW_OPENED: LoginState is LOGGED_OUT');
        front('login');
      },
      restart: () => {
        ibc('Starting Gateway');
        front('none');
        setTimeout(gateway.start, restartMs);
      },
      // The login taken: IBKR asks for its second factor.
      askCode: () => {
        ibc('detected frame entitled: Authenticating...; event=Opened');
        factor('Opened');
        front('code');
      },
      letIn: () => {
        factor('Closed');
        ibc('Login has completed');
        front('none');
        gateway.onLogin();
      },
      refuse: () => {
        factor('Closed');
        ibc('detected dialog entitled: Gateway; event=Opened');
        front('message');
        setTimeout(() => {
          ibc('IBC closing because login has not completed after Second Factor Authentication');
          gateway.restart();
        }, restartMs);
      },
    };
    // A wrong password: IB Gateway's message over the login window, until its OK is pressed.
    const notTaken = () => {
      ibc('detected frame entitled: Authenticating...; event=Opened', 'detected dialog entitled: Gateway; event=Opened');
      front('message');
    };
    const pressAt = (x: number, y: number) => {
      const { left, top, width: wide, height: high } = GATEWAY.ok;
      if (gateway.window !== 'message' || x < left || x > left + wide || y < top || y > top + high) return;
      ibc('detected dialog entitled: Gateway; event=Deactivated');
      front('login');
    };
    const KEYS: Record<number, string> = { 0xff09: '⇥', 0xff0d: '⏎' };
    let control = false;
    const press = (keysym: number, down: boolean) => {
      if (keysym === 0xffe3) control = down;
      if (!down || keysym > 0xffe0) return;
      if (control && keysym === 0x61) return void (selected = true);
      const key = KEYS[keysym] ?? String.fromCodePoint(keysym);
      received[gateway.window] += key;
      if (key === '⇥') [at, selected] = [1, false];
      else if (key !== '⏎') [fields[at], selected] = [(selected ? '' : fields[at]) + key, false];
      else if (gateway.window === 'login') (fields[0] === gateway.login.user && fields[1] === gateway.login.secret ? gateway.askCode : notTaken)();
      else if (gateway.window === 'code') (selected || fields[0] !== code ? gateway.refuse : gateway.letIn)();
    };
    const colours = bytes([1, 32], [1, 24], [1, 0], [1, 1], [2, 255], [2, 255], [2, 255], [1, 0], [1, 8], [1, 16], [1, 0], [2, 0]);
    // The page's three first messages, each bringing its answer; then those a VNC client sends, by their type.
    const welcome: [size: number, answer: Buffer][] = [
      [12, bytes([1, 1], [1, 1])],
      [1, bytes([4, 0])],
      [1, Buffer.concat([bytes([2, width], [2, height]), colours, bytes([4, 0])])],
    ];
    const server = createServer((socket) => {
      const left = [...welcome];
      let unread: Buffer = Buffer.alloc(0);
      let asked = false;
      let stale = true;
      // The whole screen in one rectangle (RRE): its background, then its windows over it.
      const show = () => {
        stale = true;
        if (!asked) return;
        const shapes = LOOK[gateway.window];
        socket.write(Buffer.concat([bytes([2, 0], [2, 1], [2, 0], [2, 0], [2, width], [2, height], [4, 2], [4, shapes.length], [4, 0]), ...shapes]));
        [asked, stale] = [false, false];
      };
      const viewer = { show, cut: () => socket.destroy() };
      viewers.add(viewer);
      socket.on('error', () => undefined);
      socket.on('close', () => viewers.delete(viewer));
      const take = (): number => {
        if (left.length > 0) {
          const [size, answer] = left[0]!;
          if (unread.length < size) return 0;
          left.shift();
          socket.write(answer);
          return size;
        }
        const type = unread[0];
        const size = { 0: 20, 2: unread.length < 4 ? Infinity : 4 + 4 * unread.readUInt16BE(2), 3: 10, 4: 8, 5: 6 }[type!] ?? Infinity;
        if (unread.length < size) return 0;
        if (type === 4) press(unread.readUInt32BE(4), unread[1] === 1);
        if (type === 5 && unread[1] === 1) pressAt(unread.readUInt16BE(2), unread.readUInt16BE(4));
        if (type === 3) {
          asked = true;
          if (stale) show();
        }
        return size;
      };
      socket.on('data', (chunk: Buffer) => {
        unread = Buffer.concat([unread, chunk]);
        for (let size = take(); size > 0; size = take()) unread = unread.subarray(size);
      });
      socket.write('RFB 003.008\n');
    });
    vnc = server;
    await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
    gateway.port = (server.address() as AddressInfo).port;
    gateway.start();
    return gateway;
  };
  type Gateway = Awaited<ReturnType<typeof drawGateway>>;
  // The log of a gateway no test draws: at its login window.
  const AT_LOGIN = '2026-12-28 09:36:44:230 IBC: Login dialog WINDOW_OPENED: LoginState is LOGGED_OUT';

  // The desk as Docker Compose runs it (main.ts): its page alone while no account is open, its server closed then started
  // again on the account picked. The desk's own code all along; what lies outside the machine is made up, to fail here.
  const serveStack = async (gateway?: Gateway, answerWithinMs = 300) => {
    dir = mkdtempSync(join(tmpdir(), 'desk-onboarding-'));
    const outside = {
      // The four sources tried before they are kept, by the only credentials they take; cut, none answers.
      cut: false,
      gatewayLog: '',
      hermesSetupCode: 0,
      ibkr: async (): Promise<void> => undefined,
      liveLoggedIn: false,
      // The live account opening once IBKR let the trader in: at once, unless a test holds it.
      live: async (): Promise<void> => undefined,
      // Every account the desk opened, in turn.
      opened: [] as AccountChoice[],
      // Every IBKR session it closed: none at the live gateway's login window (main.ts).
      closed: [] as AccountChoice[],
    };
    const liveLog = () => gateway?.log() ?? AT_LOGIN;
    if (gateway) gateway.onLogin = () => void (outside.liveLoggedIn = true);
    const fetcher = async (address: unknown, init?: RequestInit) => {
      if (outside.cut) throw new TypeError('fetch failed');
      const sent = `${String(address)} ${JSON.stringify(init?.headers)}`;
      return new Response(null, { status: [ALPACA.secret, EULERPOOL, CLAUDE, RIGHT_HOOK].some((right) => sent.includes(right)) ? 200 : 401 });
    };
    const lists = openDatabase(':memory:');
    const keys = createDataKeys(join(dir, 'data-keys.json'), { alpaca: null, eulerpool: null });
    const news = createSwitchableNews(() => keys.alpaca() && quietFeed());
    const stack = createDockerStack({
      dir,
      docker: { restart: async () => undefined, state: async () => ({ status: 'exited', exitCode: outside.hermesSetupCode }), logs: async () => outside.gatewayLog },
      containers: { paperGateway: 'ib-gateway', hermes: 'hermes', hermesSetup: 'hermes-setup' },
      hermesWebhooks: 'http://hermes:8644',
      mcpPort: 8652,
      log: () => undefined,
      sleep: (ms) => new Promise((done) => setTimeout(done, ms / 30)),
      hermesAnswers: async () => true,
    });
    const shell = {
      auth: createDeskAuth(join(dir, 'desk-auth.json'), Date.now),
      news,
      stack,
      dataSources: { keys, remakeNews: news.remake, checkAlpaca: (given: typeof ALPACA) => checkAlpacaKeys(given, fetcher), checkEulerpool: (key: string) => checkEulerpoolKey(key, fetcher) },
      checkAnthropic: (key: string) => checkAnthropicKey(key, fetcher),
      // IB Gateway's window, out of reach unless a test draws it.
      gatewayScreen: { host: '127.0.0.1', port: gateway?.port ?? 9, passwordFile: stack.vncPasswordFile },
      webhook: { settings: createWebhookSettings(join(dir, 'webhook.json')), notifier: (address: string) => webhookNotifier(address, fetcher) },
      accountSwitch: { switchTo: (mode: AccountChoice): Promise<SwitchResult> => session.switchTo(mode), askLive: (window: string): Promise<LoginResult> => session.askLive(window), giveUpLive: (window: string) => session.giveUpLive(window), loginState: async () => loginState(liveLog()), logout: (): Promise<LogoutResult> => session.logout(), state: (): SwitchState => session.state() },
      allowedHosts: new Set(['127.0.0.1']),
      logger: false,
      webRoot: WEB_ROOT,
    };
    let port = 0;
    let build: () => typeof app;
    const listen = async (mode: AccountChoice | null, make: typeof build, dropBroker = () => undefined as void): Promise<Running> => {
      build = make;
      app = make();
      port = Number(new URL(await app.listen({ host: '127.0.0.1', port })).port);
      return { mode, stop: () => app.close(), dropBroker, connected: () => mode !== null };
    };
    const session = createAccountSession<{ mode: AccountChoice }>({
      prepare: async (mode) => {
        if (mode === 'sim' && !keys.alpaca()) throw new Error('The Simulation needs free Alpaca keys.');
        if (mode === 'paper') await outside.ibkr();
        if (mode === 'live' && !outside.liveLoggedIn) throw new NeedsLogin('Live account not connected: pick it to log in to IBKR.');
        if (mode === 'live') await outside.live();
        return { mode };
      },
      start: ({ mode }) => {
        outside.opened.push(mode);
        const broker = new ScriptedBroker({ now: Date.now });
        const account = broker.account.bind(broker);
        let connected = true;
        broker.account = () => ({ ...account(), connected, simulated: mode === 'sim', mode: mode === 'live' ? 'live' : 'paper' });
        const desk = createDesk(openDatabase(':memory:'), broker, Date.now, { lists, fundamentalsReady: () => keys.eulerpool() !== null });
        journalHermesSetup(stack, desk.coaching, () => undefined, Date.now);
        return listen(mode, () => buildServer({ ...desk, ...shell }), () => {
          connected = false;
        });
      },
      idle: () => listen(null, () => buildAccountlessServer({ ...shell, prefs: createPrefStore(lists), now: Date.now })),
      discard: () => undefined,
      connected: ({ mode }) => mode !== 'live' || outside.liveLoggedIn,
      closeSession: async (mode) => {
        if (mode === 'live' && !outside.liveLoggedIn && atLoginWindow(liveLog())) return;
        outside.closed.push(mode);
        if (mode === 'live') outside.liveLoggedIn = false;
        if (mode === 'live') gateway?.restart();
      },
      ibkrAnswers: async () => false,
      checkSimulation: async () => undefined,
      now: Date.now,
      remember: () => undefined,
      swapDelayMs: 50,
      answerWithinMs,
      chosenWithinMs: 300,
      log: () => undefined,
    });
    outside.ibkr = async () => Promise.reject(new Error(NO_GATEWAY));
    await session.open('paper');
    // The engine gone, as during its restart, then back on the same address.
    const restarted = async (during: () => Promise<void>) => {
      await app.close();
      await during();
      app = build();
      await app.listen({ host: '127.0.0.1', port });
    };
    return { url: `http://127.0.0.1:${port}`, outside, restarted };
  };

  it('walks a newcomer from the welcome to the desk, and the next browser to the password', async () => {
    const url = await serve();
    await open(url);

    // Welcome: in English in this French browser, nothing to choose before the account; the steps counted on top.
    const welcome = step('Welcome');
    await welcome.waitFor();
    expect(await welcome.getByRole('radio').count()).toBe(0);
    expect(await page.locator('html').getAttribute('data-theme')).not.toBe('light');
    expect(await page.locator('[aria-current=step]').textContent()).toContain('Welcome');
    await shot('01-welcome');
    await welcome.getByRole('button', { name: 'Get started' }).click();

    // The account: refused while the two passwords differ, then created and signed in at once.
    const account = step('Your account');
    // The browser's own check, in English in this French one.
    await account.getByRole('button', { name: 'Create my account' }).click();
    expect(await account.getByLabel('First name').evaluate((field: HTMLInputElement) => field.validationMessage)).toBe('Fill in this field.');
    await account.getByLabel('First name').fill('Ada');
    await account.getByLabel(/^Password/).fill('a password');
    await account.getByLabel('Confirm the password').fill('another one');
    await account.getByRole('button', { name: 'Create my account' }).click();
    await account.getByText('The two passwords differ.').waitFor();
    await account.getByLabel('Confirm the password').fill('a password');
    await shot('02-account');
    await account.getByRole('button', { name: 'Create my account' }).click();

    // The broker first: the account open is marked, each card answers. The Simulation asks for Alpaca's keys right there,
    // tried before they are kept.
    const broker = step('Your broker');
    const simulation = broker.getByRole('radio', { name: /^Simulation/ });
    await broker.getByRole('radio', { name: /^IBKR Demo account/, checked: true }).waitFor();
    expect(await broker.getByRole('radio', { disabled: true }).count()).toBe(0);
    await shot('03-broker');
    await simulation.click();
    const keysForm = broker.getByRole('form', { name: 'Alpaca keys' });
    // One white button on the step, always at the same place: it opens what is picked.
    const openSimulation = broker.getByRole('button', { name: 'Open the Simulation' });
    expect(await broker.getByRole('button', { name: 'Continue' }).count()).toBe(0);
    await keysForm.getByLabel('Key ID').fill(ALPACA.key);
    // One key of the two: pointed at, nothing sent.
    await openSimulation.click();
    expect(await keysForm.getByLabel('Secret Key').evaluate((field: HTMLInputElement) => [field === document.activeElement, field.validationMessage])).toEqual([true, 'Fill in this field.']);
    await shot('04-simulation-keys');
    await keysForm.getByLabel('Secret Key').fill('wrongwrongwrong1');
    await openSimulation.click();
    await keysForm.getByText('Alpaca refuses these keys').waitFor();

    // Back to the account, its name corrected, then to the welcome, and forward again.
    await broker.getByRole('button', { name: 'Back' }).click();
    await expect.poll(() => account.getByLabel('First name').inputValue()).toBe('Ada');
    await shot('05-back-to-account');
    await account.getByLabel('First name').fill('Grace');
    await account.getByRole('button', { name: 'Continue' }).click();
    await broker.getByRole('button', { name: 'Back' }).click();
    await account.getByRole('button', { name: 'Back' }).click();
    await welcome.getByRole('button', { name: 'Get started' }).click();
    await expect.poll(() => account.getByLabel('First name').inputValue()).toBe('Grace');
    await account.getByLabel('First name').fill('Ada');
    await account.getByRole('button', { name: 'Continue' }).click();

    // The right keys: the Simulation opens and the steps go on by themselves.
    await simulation.click();
    await keysForm.getByLabel('Key ID').fill(ALPACA.key);
    await keysForm.getByLabel('Secret Key').fill(ALPACA.secret);
    await openSimulation.click();
    await step('Your risk limits').waitFor();
    expect(await page.content()).not.toContain(ALPACA.secret);

    // The limits: the risk of a trade brought down to 0.5%, kept with its reason.
    const limits = step('Your risk limits');
    await limits.getByLabel('Risk on this trade').fill('0.5');
    await shot('06-limits');
    await limits.getByRole('button', { name: 'Continue' }).click();
    const data = step('Data, Hermes and alerts');
    await data.waitFor();
    const config = (await (await page.request.get(`${url}${API.limits}`)).json()) as LimitConfig;
    expect(config.limits.TRADE_RISK_PCT).toBe(0.5);

    // The sources: Eulerpool's key left for later, Alpaca's given for the Simulation and not asked again.
    await data.getByRole('form', { name: 'Fundamentals (Eulerpool)' }).waitFor();
    expect(await data.getByRole('form', { name: 'Alpaca: US prices and news' }).count()).toBe(0);
    await data.getByText('Not connected yet').waitFor();
    await shot('07-data');
    // The webhook, optional too: tried by Continue, which stays on an address nothing reaches.
    const webhook = data.getByRole('form', { name: 'Webhook' });
    await webhook.getByLabel('Webhook URL').fill('https://chat.example.org/wrong');
    await data.getByRole('button', { name: 'Continue' }).click();
    await webhook.getByText('The webhook answered 404').waitFor();
    expect(channel).toEqual([]);
    await shot('07-data-webhook');
    await webhook.getByLabel('Webhook URL').fill('https://chat.example.org/right');
    await data.getByRole('button', { name: 'Continue' }).click();

    // The summary, then the desk.
    const ready = step('All set, Ada.');
    await ready.getByText('Simulation').waitFor();
    expect(await ready.getByRole('definition').allTextContents()).toEqual(['Ada', 'Simulation', '0.5%', 'On', 'Off', 'Not connected yet', 'On']);
    expect(channel).toEqual([expect.stringContaining('Flight Desk is connected')]);
    await shot('08-ready');
    const onboarding = (method: string) => page.waitForResponse((answer) => answer.url().endsWith(`${API.prefs}/onboarding`) && answer.request().method() === method);
    // The summary's own PUT (step ready) may still be on its way under load: the one awaited is the last step's.
    const done = page.waitForResponse((answer) => answer.url().endsWith(`${API.prefs}/onboarding`) && answer.request().method() === 'PUT' && (answer.request().postDataJSON() as { step?: string } | null)?.step === 'done');
    await ready.getByRole('button', { name: 'Open the desk' }).click();
    await page.getByRole('button', { name: 'Buy', exact: true }).waitFor();
    expect(await page.getByRole('dialog', { name: 'Desk setup' }).count()).toBe(0);
    expect((await done).request().postDataJSON()).toEqual({ step: 'done' });

    // Done for good, kept by the engine: a reload opens the desk.
    const read = onboarding('GET');
    await page.reload();
    await read;
    await page.getByRole('button', { name: 'Buy', exact: true }).waitFor();
    await shot('09-desk');
    expect(await page.getByRole('dialog', { name: 'Desk setup' }).count()).toBe(0);

    // The fundamental analysis without Eulerpool's key: in the menu, saying what it needs, leading to Settings › Data.
    await page.getByRole('button', { name: 'Ask Hermes' }).click();
    await page.getByRole('button', { name: /Choose what the button sends/ }).click();
    const fundamental = page.getByRole('menuitemradio', { name: /Fundamental analysis/ });
    await fundamental.getByText('Needs the free Eulerpool key: Settings › Data').waitFor();
    await shot('10-fundamental-locked');
    await fundamental.click();
    const settings = page.getByRole('form', { name: 'Fundamentals (Eulerpool)' });
    await settings.waitFor();
    await expect.poll(() => settings.evaluate((form) => form.getBoundingClientRect().top < window.innerHeight), { timeout: 3_000 }).toBe(true);
    await shot('11-settings-data');
    await settings.getByLabel('API key').fill(EULERPOOL);
    await settings.getByRole('button', { name: 'Save' }).click();
    await settings.getByText('On', { exact: true }).waitFor();
    // Back on the chart, the analysis is there to pick.
    await page.getByRole('radio', { name: 'Chart' }).click();
    const bubble = page.getByRole('button', { name: 'Ask Hermes' });
    if ((await bubble.getAttribute('aria-expanded')) !== 'true') await bubble.click();
    await page.getByRole('button', { name: /Choose what the button sends/ }).click();
    await page.getByRole('menuitemradio', { name: /Fundamental analysis/ }).getByText('Valuation, growth, margins, risks').waitFor();
    await page.getByRole('menuitemradio', { name: /Fundamental analysis/ }).click();

    // Another browser: the account exists, it asks for the password, nothing else.
    const other = await browser.newContext({ viewport: VIEWPORT, ...TRADER_BROWSER });
    const stranger = await other.newPage();
    await stranger.goto(url);
    await stranger.getByRole('button', { name: 'Open the desk' }).waitFor();
    expect(await stranger.getByRole('region', { name: 'Welcome' }).count()).toBe(0);
    expect((await stranger.request.post(`${url}${API.setup}`, { data: { name: 'Eve', password: 'a password' } })).status()).toBe(409);
    await other.close();
  });

  it('says each error of the setup Docker Compose runs, where it happens, and goes on once it is put right', async () => {
    const { url, outside, restarted } = await serveStack();
    await open(url);
    const crashes: string[] = [];
    page.on('pageerror', (failure) => crashes.push(failure.message));
    const next = (on: Locator) => on.getByRole('button', { name: 'Continue' }).click();
    // Nothing past the edge of the narrowest phone.
    const fitsPhone = async (name: string) => {
      await shot(name);
      await page.setViewportSize({ width: 360, height: 780 });
      await shot(`${name}-360`);
      expect(await page.locator('main.login-panel').evaluate((panel) => panel.scrollWidth - panel.clientWidth)).toBe(0);
      await page.setViewportSize(VIEWPORT);
    };
    const refusal = (field: Locator) => field.evaluate((input: HTMLInputElement) => [input === document.activeElement, input.validationMessage]);
    // This browser remembers a desk made before at the same address, in its light theme.
    await page.evaluate(() => localStorage.setItem('flight-desk:theme', 'light'));
    await page.reload();
    await step('Welcome').getByRole('button', { name: 'Get started' }).click();

    // The account: a password too short, then the engine away.
    const account = step('Your account');
    await account.getByLabel('First name').fill('Ada');
    await account.getByLabel(/^Password/).fill('short');
    await account.getByLabel('Confirm the password').fill('short');
    await account.getByRole('button', { name: 'Create my account' }).click();
    expect((await refusal(account.getByLabel(/^Password/)))[0]).toBe(true);
    await account.getByLabel(/^Password/).fill('a password');
    await account.getByLabel('Confirm the password').fill('a password');
    await restarted(async () => {
      await account.getByRole('button', { name: 'Create my account' }).click();
      await account.getByText(ENGINE_DOWN).waitFor();
      await fitsPhone('stack-01-engine-away');
    });
    await account.getByRole('button', { name: 'Create my account' }).click();

    // The broker: every card answers, and asks below for what it is missing.
    const broker = step('Your broker');
    const card = (name: RegExp) => broker.getByRole('radio', { name });
    const paper = card(/^IBKR Demo account/);
    await broker.waitFor();
    await fitsPhone('stack-02-broker');
    expect(await broker.getByRole('radio', { disabled: true }).count()).toBe(0);
    expect(await broker.getByRole('form').count()).toBe(0);
    expect(await page.getByText('No account', { exact: true }).count()).toBe(0);

    // The Simulation: Alpaca out of reach, then its keys refused.
    const alpaca = broker.getByRole('form', { name: 'Alpaca keys' });
    const openSimulation = broker.getByRole('button', { name: 'Open the Simulation' });
    await card(/^Simulation/).click();
    await alpaca.getByLabel('Key ID').fill(ALPACA.key);
    await alpaca.getByLabel('Secret Key').fill(ALPACA.secret);
    outside.cut = true;
    await openSimulation.click();
    await alpaca.getByText('Alpaca unreachable, keys not checked').waitFor();
    outside.cut = false;
    await alpaca.getByLabel('Secret Key').fill('wrongwrongwrong1');
    await openSimulation.click();
    await alpaca.getByText('Alpaca refuses these keys').waitFor();
    await fitsPhone('stack-03-simulation-refused');

    // The paper account instead: its login alone is asked.
    const login = broker.getByRole('form', { name: 'IBKR demo account' });
    const logIn = async (password: string) => {
      await login.getByLabel('Username').fill('ada42');
      await login.getByLabel('Password').fill(password);
      await broker.getByRole('button', { name: 'Log in' }).click();
    };
    await paper.click();
    await login.waitFor();
    expect(await alpaca.count()).toBe(0);
    await fitsPhone('stack-04-paper-login');
    await login.getByLabel('Username').fill('ada42');
    await broker.getByRole('button', { name: 'Log in' }).click();
    expect(await refusal(login.getByLabel('Password'))).toEqual([true, 'Fill in this field.']);
    // IBKR refuses the login: said, and the login asked again.
    outside.gatewayLog = 'IBC: detected dialog entitled: Login failed; event=Opened';
    await logIn('not the password');
    await login.getByText('Logging in, a minute or two…').waitFor();
    await shot('stack-05-logging-in');
    await login.getByRole('alert').getByText('IBKR refuses this login').waitFor();
    expect(await login.getByLabel('Username').inputValue()).toBe('ada42');
    await fitsPhone('stack-06-login-refused');
    // Found again by a page reloaded.
    await page.reload();
    await broker.getByRole('alert').getByText('IBKR refuses this login').waitFor();
    // Not taken, the gateway's log not telling why: both reasons are said.
    outside.gatewayLog = 'IBC: detected dialog entitled: Gateway; event=Opened';
    await logIn('not the password either');
    await login.getByRole('alert').getByText(/IBKR did not take this login.*maintenance/).waitFor();
    expect(await login.getByLabel('Username').inputValue()).toBe('ada42');
    await fitsPhone('stack-06-login-not-taken');
    // The same user logged in elsewhere: said too, and the login asked again.
    outside.gatewayLog = 'IBC: detected dialog entitled: Existing session detected; event=Opened';
    await logIn('the password');
    await login.getByRole('alert').getByText('already logged in elsewhere').waitFor();
    await fitsPhone('stack-06-login-in-use');
    await page.reload();
    await broker.getByRole('alert').getByText('already logged in elsewhere').waitFor();
    expect(await broker.getByRole('button').allInnerTexts()).toEqual(['Back', 'Log in']);
    // Taken, the account is opened at once; the gateway silent, the page says why it did not open.
    outside.gatewayLog = 'IBC: Login has completed';
    await logIn('the password');
    await broker.getByRole('alert').getByText(NO_GATEWAY).waitFor();
    expect(await page.content()).not.toContain('the password');
    await shot('stack-07-gateway-silent');
    // The login is kept, the account not open: never said "On".
    expect(await login.getByText('Saved', { exact: true }).count()).toBe(1);
    expect(await login.getByText('On', { exact: true }).count()).toBe(0);
    // Slow to open, past the engine's own wait: the page waits with it, reloaded too, then goes on by itself.
    let opened = () => undefined as void;
    outside.ibkr = () => new Promise((done) => (opened = done));
    await broker.getByRole('button', { name: 'Open the demo account' }).click();
    const opening = broker.getByRole('button', { name: 'Opening…', disabled: true });
    await opening.waitFor();
    await page.waitForTimeout(1_000);
    await page.reload();
    await opening.waitFor();
    await broker.getByRole('radio', { name: /^IBKR Demo account/, checked: true }).waitFor();
    expect(await broker.getByRole('alert').count()).toBe(0);
    opened();

    // The limits: values that mean nothing, then the engine away.
    const limits = step('Your risk limits');
    await limits.waitFor();
    // Back on the broker with an account open: marked, and Continue there to go on.
    await limits.getByRole('button', { name: 'Back' }).click();
    await broker.getByRole('radio', { name: /^IBKR Demo account/, checked: true }).waitFor();
    await shot('stack-08-broker-open');
    await next(broker);
    const risk = limits.getByLabel('Risk on this trade');
    for (const [typed, said] of [['', 'invalid value'], ['0', 'invalid value'], ['500', 'cannot go past 100%']] as const) {
      await risk.fill(typed);
      await next(limits);
      await limits.getByRole('alert').getByText(said).waitFor();
    }
    await risk.fill('0.5');
    await restarted(async () => {
      await next(limits);
      await limits.getByRole('alert').getByText(ENGINE_DOWN).waitFor();
      await fitsPhone('stack-09-limits-engine-away');
    });
    await next(limits);

    // The optional sources: each refused on its own card, what is right beside it kept.
    const data = step('Data, Hermes and alerts');
    const option = (name: string) => data.getByRole('form', { name });
    const news = option('Alpaca: US prices and news');
    const eulerpool = option('Fundamentals (Eulerpool)');
    const claude = option('Hermes, the AI assistant');
    const webhook = option('Webhook');
    await claude.waitFor();
    await news.waitFor();
    await fitsPhone('stack-10-options');
    await news.getByLabel('Key ID').fill(ALPACA.key);
    await news.getByLabel('Secret Key').fill('wrongwrongwrong1');
    await next(data);
    await news.getByText('Alpaca refuses these keys').waitFor();
    await news.getByLabel('Key ID').fill('');
    await news.getByLabel('Secret Key').fill('');
    await eulerpool.getByLabel('API key').fill('not-the-right-key');
    await next(data);
    await eulerpool.getByText('Eulerpool refuses this key').waitFor();
    await eulerpool.getByLabel('API key').fill(EULERPOOL);
    outside.cut = true;
    await next(data);
    await eulerpool.getByText('Eulerpool unreachable, key not checked').waitFor();
    outside.cut = false;
    await claude.getByLabel('Claude API key').fill('sk-ant-api03-not-the-right-one');
    await next(data);
    await claude.getByText('Anthropic refuses this key').waitFor();
    await eulerpool.getByText('On', { exact: true }).waitFor();
    await fitsPhone('stack-11-claude-refused');
    await claude.getByLabel('Claude API key').fill(CLAUDE);
    await webhook.getByLabel('Webhook URL').fill('http://chat.example.org/right');
    // Hermes' setup fails on the right key: said on the summary, then on his card.
    outside.hermesSetupCode = 1;
    await next(data);
    await webhook.getByText('starts with https://').waitFor();
    await webhook.getByLabel('Webhook URL').fill('https://chat.example.org/wrong');
    await next(data);
    await webhook.getByText('The webhook answered 401').waitFor();
    await webhook.getByLabel('Webhook URL').fill(RIGHT_HOOK);
    await next(data);
    const ready = step('All set, Ada.');
    await ready.getByText('Failed: Settings › Hermes').waitFor();
    await fitsPhone('stack-12-hermes-failed');
    await ready.getByRole('button', { name: 'Back' }).click();
    await data.getByRole('alert').getByText("Hermes' setup failed (code 1)").waitFor();
    outside.hermesSetupCode = 0;
    await claude.getByRole('button', { name: 'Change' }).click();
    await claude.getByLabel('Claude API key').fill(CLAUDE);
    await next(data);
    await ready.getByText('Ready in a few minutes').waitFor();
    expect(await ready.getByRole('definition').allTextContents()).toEqual(['Ada', 'Demo account', '0.5%', 'Off', 'On', 'Ready in a few minutes', 'On']);
    expect(await page.content()).not.toMatch(new RegExp([EULERPOOL, CLAUDE, RIGHT_HOOK].join('|')));
    await ready.getByRole('button', { name: 'Open the desk' }).click();
    await page.getByRole('button', { name: 'Buy', exact: true }).waitFor();
    expect(await page.locator('html').getAttribute('data-theme')).toBe('dark');
    // Hermes' setup, failed then done, is in the journal.
    await page.getByRole('radio', { name: /^Journal/ }).click();
    await page.getByText('Hermes is set up and ready.').waitFor();
    await page.getByText('Hermes could not be set up. Hermes\' setup failed (code 1)').waitFor();
    await shot('stack-13-journal');
    // The same card in Settings: the login kept, then given again and found in use elsewhere.
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const kept = page.getByRole('form', { name: 'IBKR demo account' });
    await kept.getByText('Saved', { exact: true }).waitFor();
    outside.gatewayLog = 'IBC: detected dialog entitled: Existing session detected; event=Opened';
    await kept.getByRole('button', { name: 'Change' }).click();
    await kept.getByLabel('Username').fill('ada42');
    await kept.getByLabel('Password').fill('the password');
    await kept.getByRole('button', { name: 'Log in' }).click();
    await kept.getByRole('alert').getByText('already logged in elsewhere').waitFor();
    expect(await kept.getByText(/^(On|Saved)$/).count()).toBe(0);
    await shot('stack-12-settings-in-use');
    // Tried again as it is, then taken by the gateway's own next try: the error leaves by itself. Then the login removed.
    await kept.getByText('Not logged in', { exact: true }).waitFor();
    await kept.getByRole('button', { name: 'Try again' }).click();
    await kept.getByText('Logging in, a minute or two…').waitFor();
    await kept.getByRole('alert').getByText('already logged in elsewhere').waitFor();
    outside.gatewayLog = 'IBC: Login has completed';
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await kept.getByText('Saved', { exact: true }).waitFor();
    expect(await kept.getByRole('alert').count()).toBe(0);
    expect(await kept.getByRole('button', { name: 'Try again' }).count()).toBe(0);
    await kept.getByRole('button', { name: 'Remove' }).click();
    await kept.getByLabel('Username').waitFor();
    expect(await kept.getByLabel('Username').inputValue()).toBe('');
    await shot('stack-14-settings-removed');
    expect(crashes).toEqual([]);
  });

  it('opens the live account from the setup, through IB Gateway’s window, then the desk with every option left for later', async () => {
    const { url, outside } = await serveStack();
    await open(url);
    await step('Welcome').getByRole('button', { name: 'Get started' }).click();
    const account = step('Your account');
    await account.getByLabel('First name').fill('Ada');
    await account.getByLabel(/^Password/).fill('a password');
    await account.getByLabel('Confirm the password').fill('a password');
    await account.getByRole('button', { name: 'Create my account' }).click();

    const broker = step('Your broker');
    await broker.getByRole('radio', { name: /^IBKR Live account/ }).click();
    await shot('live-01-picked');
    const openLive = broker.getByRole('button', { name: 'Open the live account' });
    const window = page.getByRole('dialog', { name: 'Live account login' });
    // Left without logging in, nothing opened; asked again, then let in by IBKR: the steps go on by themselves.
    await openLive.click();
    await window.waitFor();
    await shot('live-02-window');
    await window.getByRole('button', { name: 'Cancel' }).click();
    await openLive.click();
    await window.waitFor();
    outside.liveLoggedIn = true;
    const limits = step('Your risk limits');
    await limits.waitFor();
    await limits.getByRole('button', { name: 'Continue' }).click();
    await step('Data, Hermes and alerts').getByRole('button', { name: 'Continue' }).click();
    const ready = step('All set, Ada.');
    await ready.getByText('Live account').waitFor();
    expect(await ready.getByRole('definition').allTextContents()).toEqual(['Ada', 'Live account', '1%', 'Off', 'Off', 'No key', 'Off']);
    await shot('live-03-ready');
    await ready.getByRole('button', { name: 'Open the desk' }).click();
    await page.getByRole('button', { name: 'Buy', exact: true }).waitFor();
  });

  it('shows the whole live login on a phone, from the setup and from the desk, and leaves it as it was on a computer', async () => {
    const { url, outside } = await serveStack(await drawGateway());
    const size = { width: 390, height: 844 };
    await open(url, { ...devices['iPhone 14'], viewport: size });
    const sheet = page.getByRole('dialog', { name: 'Live account login' });
    // The username, the password and "Log in", at one same moment: the sheet slides as it opens.
    const form = async () => {
      const [user, secret, button] = await sheet.locator('form :is(input, button)').evaluateAll((all) => all.map((each) => { const { x, y, width, bottom } = each.getBoundingClientRect(); return { x, y, width, bottom }; }));
      return { user: user!, secret: secret!, button: button! };
    };
    // IB Gateway's window whole in its frame, enlarged and centred there: the page does it every second. Before that,
    // the gateway's whole screen is shown, small, or the window as the last width framed it.
    const framed = () =>
      sheet.locator('canvas').evaluate((canvas, { width, window }) => {
        const [drawn, frame] = [canvas.getBoundingClientRect(), canvas.closest('.overflow-hidden')!.getBoundingClientRect()];
        const zoom = drawn.width / width;
        const [left, top] = [drawn.left + window.left * zoom - frame.left, drawn.top + window.top * zoom - frame.top];
        const [right, bottom] = [frame.width - left - window.width * zoom, frame.height - top - window.height * zoom];
        const nearest = Math.min(left, top, right, bottom);
        return nearest > 0 && nearest < 20 && Math.abs(left - right) < 3 && Math.abs(top - bottom) < 3;
      }, GATEWAY);
    const fitsPhone = async (name: string) => {
      await sheet.getByRole('button', { name: 'Log in' }).waitFor();
      for (const width of [360, 390, 430]) {
        await page.setViewportSize({ ...size, width });
        expect(await sheet.evaluate((each) => each.scrollWidth - each.clientWidth), `${name}, ${width} px`).toBe(0);
        await expect.poll(framed, { message: `${name}, ${width} px`, timeout: STEP_TIMEOUT_MS }).toBe(true);
        // One under the other, each as wide as the sheet's content.
        const { user, secret, button } = await form();
        for (const each of [user, secret, button]) expect([each.x, each.width]).toEqual([20, width - 40]);
        expect(secret.y).toBeGreaterThan(user.bottom);
        expect(button.y).toBeGreaterThan(secret.bottom);
        await shot(`login-${name}-${width}`);
      }
    };

    await step('Welcome').getByRole('button', { name: 'Get started' }).click();
    const account = step('Your account');
    await account.getByLabel('First name').fill('Ada');
    await account.getByLabel(/^Password/).fill('a password');
    await account.getByLabel('Confirm the password').fill('a password');
    await account.getByRole('button', { name: 'Create my account' }).click();
    const broker = step('Your broker');
    await broker.getByRole('radio', { name: /^IBKR Live account/ }).click();
    await broker.getByRole('button', { name: 'Open the live account' }).click();
    await fitsPhone('setup');
    outside.liveLoggedIn = true;
    await step('Your risk limits').getByRole('button', { name: 'Continue' }).click();
    await step('Data, Hermes and alerts').getByRole('button', { name: 'Continue' }).click();
    // The engine told the setup is over before its server starts again on another account, which would lose it.
    const over = page.waitForResponse((answer) => answer.url().endsWith('/onboarding') && (answer.request().postData() ?? '').includes('done'));
    await step('All set, Ada.').getByRole('button', { name: 'Open the desk' }).click();
    await over;

    // From the desk: on paper, then the live account asked again.
    outside.ibkr = async () => undefined;
    outside.liveLoggedIn = false;
    const pick = async (name: RegExp) => {
      await page.getByRole('button', { name: 'Switch account' }).click();
      await page.getByRole('menuitemradio', { name }).click();
    };
    await pick(/^IBKR Demo account/);
    await page.getByRole('button', { name: 'Switch account' }).getByText('Demo').waitFor();
    await pick(/^IBKR Live account/);
    await fitsPhone('desk');

    // On a computer, its window narrow too: the same frame, and the login on one row.
    for (const width of [1000, VIEWPORT.width]) {
      await page.setViewportSize({ ...VIEWPORT, width });
      await expect.poll(framed, { message: `computer, ${width} px`, timeout: STEP_TIMEOUT_MS }).toBe(true);
      const frame = sheet.locator('div.overflow-hidden').filter({ has: page.locator('canvas') });
      expect(await frame.evaluate((each) => [(each as HTMLElement).offsetWidth, (each as HTMLElement).offsetHeight])).toEqual([760, 560]);
      const { user, secret, button } = await form();
      expect([user.width, secret.width]).toEqual([176, 176]);
      expect(secret.bottom).toBeCloseTo(user.bottom);
      expect(button.bottom).toBeCloseTo(user.bottom);
      await shot(`login-computer-${width}`);
    }
  });

  // The live account's login window once IBKR let the trader in, the account still opening (tens of seconds with full
  // lists): the page's question not answered yet, or answered that it opens.
  const sheet = () => page.getByRole('dialog', { name: 'Live account login' });
  const letIn = async (outside: Awaited<ReturnType<typeof serveStack>>['outside'], told: boolean) => {
    let open = () => undefined as void;
    let asked = false;
    const opening = new Promise<void>((done) => (open = done));
    outside.live = () => {
      asked = true;
      return opening;
    };
    outside.liveLoggedIn = true;
    await expect.poll(() => asked, { timeout: STEP_TIMEOUT_MS }).toBe(true);
    if (told) await sheet().getByText('Logged in: switching to live…').waitFor();
    return open;
  };
  // Time for an account to open, and for a page to leave it: what must not happen.
  const LATER_MS = 2500;
  // The desk's account made, then the account open as the window comes up.
  const onDesk = async (from: AccountChoice | null, { told = false, gateway, device }: { told?: boolean; gateway?: Gateway; device?: BrowserContextOptions } = {}) => {
    const { url, outside } = await serveStack(gateway, told ? 300 : 10_000);
    outside.ibkr = async () => undefined;
    await open(url, device);
    const post = ([address, body]: string[]) => fetch(address!, { method: 'POST', headers: { 'content-type': 'application/json' }, body }).then(({ status }) => status);
    expect(await page.evaluate(post, [API.setup, JSON.stringify({ name: 'Ada', password: 'a password' })])).toBe(204);
    if (from === 'sim') await page.evaluate(([address, body]) => fetch(address!, { method: 'PUT', headers: { 'content-type': 'application/json' }, body }), [API.dataSettings, JSON.stringify({ alpaca: ALPACA })]);
    if (from) {
      outside.liveLoggedIn = from === 'live';
      expect(await page.evaluate(post, [API.accountSwitch, JSON.stringify({ mode: from, confirmLive: from === 'live' })])).toBe(202);
      await expect.poll(() => outside.opened).toEqual([from]);
      if (from === 'live') {
        expect(await page.evaluate(post, [API.accountLogout, '{}'])).toBe(202);
        expect(outside.closed.splice(0)).toEqual(['live']);
      }
    }
    await page.reload();
    if (!from) {
      await step('No account open').getByRole('radio', { name: /^IBKR Live account/ }).click();
      await step('No account open').getByRole('button', { name: 'Open the live account' }).click();
      return outside;
    }
    const menu = page.getByRole('button', { name: 'Switch account' });
    await menu.click();
    await page.getByRole('menuitemradio', { name: /live account/i }).click();
    await sheet().waitFor();
    return outside;
  };
  const closings = {
    button: () => sheet().getByRole('button', { name: 'Cancel' }).click(),
    escape: () => page.keyboard.press('Escape'),
    beside: () => page.mouse.click(8, 450),
    // A phone's sheet, pulled down by its grip.
    pulled: async () => {
      const grip = (await sheet().locator('> .sheet-grip').boundingBox())!;
      const [x, y] = [grip.x + grip.width / 2, grip.y + grip.height / 2];
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x, y + 160, { steps: 8 });
      await page.mouse.up();
    },
  };
  const PHONE = { ...devices['iPhone 14'], viewport: { width: 390, height: 844 } };
  const LAMP: Record<AccountChoice, string> = { paper: 'Demo account', sim: 'Simulation', live: 'Disconnected' };

  // Closed before the page knows IBKR said yes, then while it says it switches; by each of its ways out.
  it.each([
    { from: 'paper', told: false, close: 'escape' },
    { from: 'paper', told: true, close: 'button' },
    { from: 'sim', told: false, close: 'button' },
    { from: 'sim', told: true, close: 'beside' },
    { from: 'live', told: false, close: 'button' },
    { from: 'live', told: true, close: 'escape' },
  ] as const)('stays where it was when the live login is given up: $from, told $told, by $close', async ({ from, told, close }) => {
    const outside = await onDesk(from, { told });
    const release = await letIn(outside, told);
    await shot(`given-up-${from}-${told ? 'told' : 'untold'}`);
    await closings[close]();
    await sheet().waitFor({ state: 'hidden' });
    // The session IBKR let in, closed at once; nothing opened, then or once the account would have been ready.
    await expect.poll(() => outside.closed).toEqual(['live']);
    release();
    await page.waitForTimeout(LATER_MS);
    expect(outside.opened).toEqual([from]);
    await page.getByRole('button', { name: 'Switch account' }).getByText(LAMP[from]).waitFor();
    await page.reload();
    await page.getByRole('button', { name: 'Switch account' }).getByText(LAMP[from]).waitFor();
    await shot(`given-up-${from}-${told ? 'told' : 'untold'}-after`);
    expect(outside.closed).toEqual(['live']);
  });

  it.each([false, true])('opens no account when the live login is given up in the setup, told %s, then opens the one picked', async (told) => {
    const { url, outside } = await serveStack(undefined, told ? 300 : 10_000);
    await open(url);
    await step('Welcome').getByRole('button', { name: 'Get started' }).click();
    const account = step('Your account');
    await account.getByLabel('First name').fill('Ada');
    await account.getByLabel(/^Password/).fill('a password');
    await account.getByLabel('Confirm the password').fill('a password');
    await account.getByRole('button', { name: 'Create my account' }).click();
    const broker = step('Your broker');
    await broker.getByRole('radio', { name: /^IBKR Live account/ }).click();
    await broker.getByRole('button', { name: 'Open the live account' }).click();
    const release = await letIn(outside, told);
    await closings.button();
    await expect.poll(() => outside.closed).toEqual(['live']);
    release();
    await page.waitForTimeout(LATER_MS);
    expect(outside.opened).toEqual([]);
    await shot(`given-up-setup-${told ? 'told' : 'untold'}-after`);
    // The step is not left hanging: another account opens from there, and the steps go on.
    await broker.getByRole('radio', { name: /^Simulation/ }).click();
    const keys = broker.getByRole('form', { name: 'Alpaca keys' });
    await keys.getByLabel('Key ID').fill(ALPACA.key);
    await keys.getByLabel('Secret Key').fill(ALPACA.secret);
    await broker.getByRole('button', { name: 'Open the Simulation' }).click();
    await step('Your risk limits').waitFor();
    expect(outside.opened).toEqual(['sim']);
  });

  it.each(['closed', 'offline'] as const)('opens nothing once the page of the live login is %s', async (gone) => {
    const outside = await onDesk('paper');
    const before = [...outside.opened];
    const release = await letIn(outside, false);
    if (gone === 'closed') await page.close();
    else await context.setOffline(true);
    release();
    await new Promise((done) => setTimeout(done, LATER_MS));
    expect(outside.opened).toEqual(before);
    if (gone === 'closed') return;
    // Its yes never left: said, the desk where it was.
    await page.getByRole('alert').getByText(ENGINE_DOWN).waitFor();
    await shot('gone-offline');
    // Back, the account is asked again: the session IBKR let in is still good, no second login.
    await context.setOffline(false);
    await page.getByRole('button', { name: 'Switch account' }).click();
    await page.getByRole('menuitemradio', { name: /^IBKR Live account/ }).click();
    await page.getByRole('button', { name: 'Switch account' }).getByText('Live account').waitFor();
    expect(outside.opened).toEqual([...before, 'live']);
    expect(outside.closed).toEqual([]);
  });

  // The login itself: what the page types, and in which of the gateway's windows.
  const CODE = '482913';
  const LOGIN_TYPED = 'ada42⇥the password⏎';
  const codeField = () => sheet().getByRole('textbox', { name: 'Security code' });
  const logIn = async (click: (button: Locator) => Promise<void> = (button) => button.click()) => {
    await sheet().getByLabel('IBKR username').fill('ada42');
    await sheet().getByLabel('Password').fill('the password');
    await click(sheet().getByRole('button', { name: 'Log in' }));
  };
  const noField = async () => expect(await sheet().locator('form').evaluateAll((all) => all.filter((form) => form.checkVisibility()).length)).toBe(0);
  const live = (phone: boolean) => page.getByRole('button', { name: 'Switch account' }).getByText(phone ? 'Live' : 'IBKR Live account', { exact: true }).waitFor();
  // The page left for the app that gives the code, its link cut there, then back on it.
  const roundTrip = async (gateway: Gateway) => {
    const seen = (state: string) =>
      page.evaluate((now) => {
        Object.defineProperty(document, 'visibilityState', { value: now, configurable: true });
        document.dispatchEvent(new Event('visibilitychange'));
      }, state);
    await seen('hidden');
    gateway.cut();
    await page.waitForTimeout(1000);
    await seen('visible');
  };
  // The sheet as the trader sees it: the window drawn, the fields empty.
  const seenAt = async (name: string) => {
    await sheet().locator('canvas').waitFor();
    await page.waitForTimeout(1200);
    expect(await sheet().evaluate((each) => each.scrollWidth - each.clientWidth)).toBe(0);
    await shot(`code-${name}`);
  };

  it.each([
    { on: 'computer', device: undefined },
    { on: 'phone', device: PHONE },
  ])('logs in to the live account with a code fetched in another app and pasted, on a $on', async ({ on, device }) => {
    const gateway = await drawGateway({ code: CODE });
    const outside = await onDesk('paper', { gateway, device });
    await seenAt(`${on}-1-login`);
    // Touched twice, sent once: the second touch would type the username where the code goes.
    await logIn((button) => button.dblclick());
    await codeField().waitFor();
    expect(await sheet().getByRole('button', { name: 'Log in' }).count()).toBe(0);
    await seenAt(`${on}-2-code`);
    if (device) {
      await page.setViewportSize({ width: 360, height: 780 });
      await seenAt('phone-2-code-360');
      // An iPhone's keyboard over the page (shell/keyboard.ts), one of digits, with no key to send: the button above it.
      // Over what the page itself measures, no keyboard here, a moment after its size changed.
      const keyboard = (rule: string) =>
        page.evaluate((text) => {
          const rules = new CSSStyleSheet();
          rules.replaceSync(text);
          document.adoptedStyleSheets = [rules];
        }, rule);
      await page.setViewportSize({ width: 390, height: 844 });
      await keyboard(':root { --keyboard: 336px !important }');
      await codeField().focus();
      await seenAt('phone-2-code-keyboard');
      const button = (await sheet().getByRole('button', { name: 'Send code' }).boundingBox())!;
      expect(button.y + button.height).toBeLessThanOrEqual(844 - 336);
      await keyboard('');
    }
    // Away for the code, its first digits already there: the page is the same on the way back, and its field too.
    await codeField().fill('48');
    await page.evaluate(() => Object.assign(window, { same: true }));
    await roundTrip(gateway);
    expect(await codeField().inputValue()).toBe('48');
    // Pasted as an app shows it.
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.evaluate(() => navigator.clipboard.writeText('482 913 '));
    await codeField().press('Control+A');
    await codeField().press('Control+V');
    expect(await codeField().inputValue()).toBe('482 913 ');
    await sheet().getByRole('button', { name: 'Send code' }).click();
    await expect.poll(() => gateway.received.code).toBe(`${CODE}⏎`);
    expect(gateway.received).toEqual({ login: LOGIN_TYPED, code: `${CODE}⏎`, message: '', none: '' });
    expect(await page.evaluate(() => 'same' in window)).toBe(true);
    expect(await page.locator('[name=code]').evaluateAll((all) => all.map((field) => (field as HTMLInputElement).value).join(''))).toBe('');
    await live(on === 'phone');
    expect(outside.opened).toEqual(['paper', 'live']);
  });

  it('says a code was refused, types nothing until the window is back, then logs in with a new one', async () => {
    const gateway = await drawGateway({ code: CODE, restartMs: 4000 });
    const outside = await onDesk('paper', { gateway, device: PHONE });
    await logIn();
    await codeField().fill('000000');
    await sheet().getByRole('button', { name: 'Send code' }).click();
    await sheet().getByText('IBKR refused this code. The window restarts by itself in about a minute. Then log in again, with a new code.').waitFor();
    await seenAt('phone-3-refused');
    await noField();
    expect(gateway.received).toMatchObject({ login: LOGIN_TYPED, code: '000000⏎', message: '', none: '' });
    await logIn();
    await codeField().waitFor();
    expect(await codeField().inputValue()).toBe('');
    await codeField().fill(CODE);
    await sheet().getByRole('button', { name: 'Send code' }).click();
    await live(true);
    expect(gateway.received).toEqual({ login: LOGIN_TYPED.repeat(2), code: `000000⏎${CODE}⏎`, message: '', none: '' });
    expect(outside.opened).toEqual(['paper', 'live']);
  });

  it('gives the login back once the message of a wrong password is closed in the window, nothing typed over it', async () => {
    const gateway = await drawGateway({ code: CODE });
    await onDesk('paper', { gateway, device: PHONE });
    await sheet().getByLabel('IBKR username').fill('ada42');
    await sheet().getByLabel('Password').fill('a wrong one');
    await sheet().getByRole('button', { name: 'Log in' }).click();
    await sheet().getByText('IB Gateway shows a message. Read it, then press OK in the window to log in again.').waitFor();
    await noField();
    await seenAt('phone-6-message');
    const canvas = sheet().locator('canvas');
    const drawn = (await canvas.boundingBox())!.width / GATEWAY.width;
    const { left, top, width, height } = GATEWAY.ok;
    await canvas.tap({ position: { x: (left + width / 2) * drawn, y: (top + height / 2) * drawn } });
    await sheet().getByRole('button', { name: 'Log in' }).waitFor();
    // The username is still there, the password is not.
    expect(await sheet().getByLabel('IBKR username').inputValue()).toBe('ada42');
    expect(await sheet().getByLabel('Password').inputValue()).toBe('');
    await logIn();
    await codeField().waitFor();
    expect(gateway.received).toEqual({ login: `ada42⇥a wrong one⏎${LOGIN_TYPED}`, code: '', message: '', none: '' });
  });

  it('lets an approval in IBKR Mobile do without a code, nothing typed', async () => {
    const gateway = await drawGateway();
    const outside = await onDesk('paper', { gateway, device: PHONE });
    await logIn();
    await sheet().getByText('If IBKR Mobile asks you to approve the login, approve it there: nothing to type here.').waitFor();
    gateway.letIn();
    await live(true);
    expect(gateway.received).toEqual({ login: LOGIN_TYPED, code: '', message: '', none: '' });
    expect(outside.opened).toEqual(['paper', 'live']);
  });

  it('types nothing while it cannot tell what the window waits for, nor in a window that has moved since', async () => {
    const gateway = await drawGateway({ code: CODE });
    await onDesk('paper', { gateway });
    await sheet().getByLabel('IBKR username').fill('ada42');
    await sheet().getByLabel('Password').fill('the password');
    // The window at its code in the same instant: the page still shows the login.
    gateway.askCode();
    await sheet().getByRole('button', { name: 'Log in', includeHidden: true }).evaluate((button: HTMLButtonElement) => button.click());
    await codeField().waitFor();
    await sheet().getByText('Nothing was typed: the window waits for something else now.').waitFor();
    gateway.forget();
    await sheet().getByText('The desk cannot tell what this window is waiting for, so it types nothing. Type in it yourself, or cancel and pick the live account again.').waitFor();
    await noField();
    await seenAt('computer-4-unknown');
    expect(gateway.received).toEqual({ login: '', code: '', message: '', none: '' });
  });

  it.each([
    { from: 'paper', at: 'the desk' },
    { from: null, at: 'the setup' },
  ] as const)('takes the login up again where it was when its page is loaded again, from $at', async ({ from }) => {
    const gateway = await drawGateway({ code: CODE });
    const outside = await onDesk(from, { gateway, device: PHONE });
    await logIn();
    await codeField().waitFor();
    await page.reload();
    await codeField().fill(CODE);
    await sheet().getByRole('button', { name: 'Send code' }).click();
    await expect.poll(() => outside.opened.at(-1), { timeout: STEP_TIMEOUT_MS }).toBe('live');
    expect(outside.closed).toEqual([]);
    expect(gateway.received).toMatchObject({ login: LOGIN_TYPED, code: `${CODE}⏎` });
  });

  it('brings no login back when it was closed on purpose, its page loaded again, and closes what it had begun', async () => {
    const gateway = await drawGateway({ code: CODE });
    const outside = await onDesk('paper', { gateway, device: PHONE });
    await logIn();
    await codeField().waitFor();
    // The engine knows of the sheet from its first question on, three seconds after it opened.
    await page.waitForResponse((answer) => answer.url().includes(`${API.liveLogin}/`));
    await closings.pulled();
    await sheet().waitFor({ state: 'hidden' });
    await expect.poll(() => outside.closed).toEqual(['live']);
    await page.reload();
    await page.getByRole('button', { name: 'Switch account' }).getByText('Demo').waitFor();
    // Let in all the same, from elsewhere: no window of the desk says yes.
    outside.liveLoggedIn = true;
    await page.waitForTimeout(LATER_MS);
    expect(await sheet().count()).toBe(0);
    expect(outside.opened).toEqual(['paper']);
  });

  it('says a file of the page is missing, and takes the login up again once loaded', async () => {
    const gateway = await drawGateway({ code: CODE });
    await onDesk('paper', { gateway, device: PHONE });
    // As after an update of the desk under a page left open.
    await page.route(/\/assets\/rfb-/, (route) => route.fulfill({ status: 404 }));
    await page.reload();
    await sheet().getByText('A file of this page is missing').waitFor();
    await noField();
    await shot('code-phone-5-missing');
    await page.unroute(/\/assets\/rfb-/);
    await sheet().getByRole('button', { name: 'Reload' }).click();
    await sheet().getByRole('button', { name: 'Log in' }).waitFor();
    await sheet().locator('canvas').waitFor();
  });

  it.each([
    { on: 'a computer', device: undefined, lamp: 'IBKR Live account' },
    { on: 'a phone', device: PHONE, lamp: 'Live' },
  ])('opens the live account from the desk on $on, slow to open, its window closing by itself', async ({ on, device, lamp }) => {
    const outside = await onDesk('sim', { told: true, gateway: await drawGateway(), device });
    const name = on.split(' ')[1]!;
    const phone = device !== undefined;
    // Given up a first time, on a phone by pulling the sheet down: the login is asked again, from the start.
    let release = await letIn(outside, true);
    await sheet().getByRole('button', { name: 'Log in' }).waitFor();
    await page.waitForTimeout(1200);
    await shot(`slow-${name}-opening`);
    await (phone ? closings.pulled() : closings.beside());
    await sheet().waitFor({ state: 'hidden' });
    await expect.poll(() => outside.closed).toEqual(['live']);
    release();
    await shot(`slow-${name}-given-up`);
    const menu = page.getByRole('button', { name: 'Switch account' });
    await menu.click();
    await page.getByRole('menuitemradio', { name: /^IBKR Live account/ }).click();
    await sheet().waitFor();
    release = await letIn(outside, true);
    // The page asleep behind IBKR Mobile as the account gets ready, none of its code running: it waits for the page to
    // come back.
    const chrome = await context.newCDPSession(page);
    if (phone) {
      await chrome.send('Debugger.enable');
      await chrome.send('Debugger.pause');
    }
    release();
    if (phone) {
      await new Promise((done) => setTimeout(done, 4000));
      expect(outside.opened).toEqual(['sim']);
      await chrome.send('Debugger.disable');
    }
    await sheet().waitFor({ state: 'hidden' });
    await menu.getByText(lamp, { exact: true }).waitFor();
    await shot(`slow-${name}-open`);
    expect(outside.opened).toEqual(['sim', 'live']);
    expect(outside.closed).toEqual(['live']);
  });

  it('on a desk whose account was made at the terminal, with none open, says why and offers the same choice', async () => {
    const { url } = await serveStack();
    await open(url);
    // From the page: Playwright's own request dates the session cookie by the tests' clock, past for the browser.
    const made = (address: string) => fetch(address, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Ada', password: 'a password' }) }).then(({ status }) => status);
    expect(await page.evaluate(made, API.setup)).toBe(204);
    await page.reload();
    const none = step('No account open');
    await none.getByRole('radio', { name: /^Simulation/ }).click();
    await shot('none-01-open');
    const keys = none.getByRole('form', { name: 'Alpaca keys' });
    // On a phone what it asks comes into view by itself, and Enter opens the account.
    await page.setViewportSize({ width: 390, height: 780 });
    await none.getByRole('radio', { name: /^IBKR Demo account/ }).click();
    const login = none.getByRole('form', { name: 'IBKR demo account' });
    await expect.poll(() => login.evaluate((form) => form.getBoundingClientRect().bottom <= window.innerHeight)).toBe(true);
    await shot('none-02-phone');
    await page.setViewportSize(VIEWPORT);
    await none.getByRole('radio', { name: /^Simulation/ }).click();
    await keys.getByLabel('Key ID').fill(ALPACA.key);
    await keys.getByLabel('Secret Key').fill(ALPACA.secret);
    await keys.getByLabel('Secret Key').press('Enter');
    await page.getByRole('button', { name: 'Buy', exact: true }).waitFor();
    expect(await page.getByRole('dialog', { name: 'Desk setup' }).count()).toBe(0);
  });
});
