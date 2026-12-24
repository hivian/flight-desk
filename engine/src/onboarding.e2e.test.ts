/// <reference lib="dom" />
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { API } from '../../shared/api.ts';
import type { AccountChoice, LimitConfig } from '../../shared/schemas.ts';
import { TRADER_BROWSER, mantraRead } from './browser-fixtures.ts';
import { openDatabase } from './db/database.ts';
import { createDesk } from './desk.ts';
import { webhookNotifier } from './monitor/webhook.ts';
import { createSwitchableNews, type NewsFeed } from './news/news-feed.ts';
import { buildServer } from './server.ts';
import { createDataKeys } from './settings/data-keys.ts';
import { createDeskAuth } from './settings/desk-auth.ts';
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
  const open = async (url: string) => {
    context = await browser.newContext({ viewport: VIEWPORT, ...TRADER_BROWSER });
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
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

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

    // Alpaca's keys, optional: tried before they are kept, a wrong one said as refused, never shown again.
    const alpaca = step('Alpaca keys');
    const keysForm = alpaca.getByRole('form', { name: 'Alpaca: US prices and news' });
    const goOn = alpaca.getByRole('button', { name: 'Continue' });
    await keysForm.getByLabel('Key ID').fill(ALPACA.key);
    expect(await alpaca.getByRole('button', { name: 'Save' }).count()).toBe(0);
    // One key of the two: pointed at, nothing sent.
    await goOn.click();
    expect(await keysForm.getByLabel('Secret Key').evaluate((field: HTMLInputElement) => [field === document.activeElement, field.validationMessage])).toEqual([true, 'Fill in this field.']);
    await shot('03-alpaca-half');
    await keysForm.getByLabel('Secret Key').fill('wrongwrongwrong1');
    await goOn.click();
    await keysForm.getByText('Alpaca refuses these keys').waitFor();
    await shot('03-alpaca');
    await keysForm.getByLabel('Secret Key').fill(ALPACA.secret);
    await goOn.click();

    // The broker: the Simulation picked, open with the keys; the real account left to the account menu.
    const broker = step('Your broker');
    await broker.waitFor();
    expect(await page.content()).not.toContain(ALPACA.secret);
    await broker.getByRole('radio', { name: /^Paper account/, checked: true }).waitFor();
    expect(await broker.getByRole('radio', { name: /^Live account/ }).isDisabled()).toBe(true);
    await broker.getByRole('radio', { name: /^Simulation/ }).click();
    await broker.getByRole('radio', { name: /^Simulation/, checked: true }).waitFor();
    await shot('04-broker');
    await broker.getByRole('button', { name: 'Continue' }).click();

    // The limits: the risk of a trade brought down to 0.5%, kept with its reason.
    const limits = step('Your risk limits');
    await limits.getByLabel('Risk on this trade').fill('0.5');
    await shot('05-limits');
    await limits.getByRole('button', { name: 'Continue' }).click();
    const data = step('Data, Hermes and alerts');
    await data.waitFor();
    const config = (await (await page.request.get(`${url}${API.limits}`)).json()) as LimitConfig;
    expect(config.limits.TRADE_RISK_PCT).toBe(0.5);

    // The sources: Eulerpool's key left for later, Alpaca's given at its own step.
    await data.getByRole('form', { name: 'Fundamentals (Eulerpool)' }).waitFor();
    expect(await data.getByRole('form', { name: 'Alpaca: US prices and news' }).count()).toBe(0);
    await data.getByText('Not connected yet').waitFor();
    await shot('06-data');
    // The webhook, optional too: tried by Continue, which stays on an address nothing reaches.
    const webhook = data.getByRole('form', { name: 'Webhook' });
    await webhook.getByLabel('Webhook URL').fill('https://chat.example.org/wrong');
    await data.getByRole('button', { name: 'Continue' }).click();
    await webhook.getByText('The webhook answered 404').waitFor();
    expect(channel).toEqual([]);
    await shot('06-data-webhook');
    await webhook.getByLabel('Webhook URL').fill('https://chat.example.org/right');
    await data.getByRole('button', { name: 'Continue' }).click();

    // The summary, then the desk.
    const ready = step('All set, Ada.');
    await ready.getByText('Simulation').waitFor();
    expect(await ready.getByRole('definition').allTextContents()).toEqual(['Ada', 'Simulation', '0.5%', 'On', 'Off', 'Not connected yet', 'On']);
    expect(channel).toEqual([expect.stringContaining('Flight Desk is connected')]);
    await shot('07-ready');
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
    await shot('08-desk');
    expect(await page.getByRole('dialog', { name: 'Desk setup' }).count()).toBe(0);

    // The fundamental analysis without Eulerpool's key: in the menu, saying what it needs, leading to Settings › Data.
    await page.getByRole('button', { name: 'Ask Hermes' }).click();
    await page.getByRole('button', { name: /Choose what the button sends/ }).click();
    const fundamental = page.getByRole('menuitemradio', { name: /Fundamental analysis/ });
    await fundamental.getByText('Needs the free Eulerpool key: Settings › Data').waitFor();
    await shot('09-fundamental-locked');
    await fundamental.click();
    const settings = page.getByRole('form', { name: 'Fundamentals (Eulerpool)' });
    await settings.waitFor();
    await expect.poll(() => settings.evaluate((form) => form.getBoundingClientRect().top < window.innerHeight), { timeout: 3_000 }).toBe(true);
    await shot('10-settings-data');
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
});
