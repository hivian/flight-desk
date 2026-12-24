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
import { createSwitchableNews, type NewsFeed } from './news/news-feed.ts';
import { buildServer } from './server.ts';
import { createDataKeys } from './settings/data-keys.ts';
import { createDeskAuth } from './settings/desk-auth.ts';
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
  // The desk as the engine starts it on a machine of its own: no account yet.
  const serve = async () => {
    dir = mkdtempSync(join(tmpdir(), 'desk-onboarding-'));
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
          if (given.secret !== ALPACA.secret) throw new Error('Alpaca refuse ces clés : vérifie l’identifiant (Key ID) et la clé secrète.');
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
    if (!existsSync(`${WEB_ROOT}/index.html`)) throw new Error(`Interface absente de ${WEB_ROOT} : lance npm run build.`);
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

    // Welcome: the language and the look, before any account; the steps counted on top.
    const welcome = step('Bienvenue');
    await welcome.waitFor();
    await welcome.getByRole('radio', { name: 'English' }).click();
    await step('Welcome').getByRole('button', { name: 'Get started' }).waitFor();
    await step('Welcome').getByRole('radio', { name: 'Français' }).click();
    await welcome.getByRole('radio', { name: 'Clair' }).click();
    await welcome.getByRole('radio', { name: 'Sombre' }).click();
    expect(await page.locator('[aria-current=step]').textContent()).toContain('Bienvenue');
    await shot('01-welcome');
    await welcome.getByRole('button', { name: 'Commencer' }).click();

    // The account: refused while the two passwords differ, then created and signed in at once.
    const account = step('Ton compte');
    await account.getByLabel('Prénom').fill('Ada');
    await account.getByLabel(/^Mot de passe/).fill('un mot de passe');
    await account.getByLabel('Confirme le mot de passe').fill('un autre');
    await account.getByRole('button', { name: 'Créer mon compte' }).click();
    await account.getByText('Les deux mots de passe diffèrent.').waitFor();
    await account.getByLabel('Confirme le mot de passe').fill('un mot de passe');
    await shot('02-account');
    await account.getByRole('button', { name: 'Créer mon compte' }).click();

    // Alpaca's keys, optional: tried before they are kept, a wrong one said as refused, never shown again.
    const alpaca = step('Clés Alpaca');
    await alpaca.getByRole('button', { name: 'Plus tard' }).waitFor();
    const keysForm = alpaca.getByRole('form', { name: 'Alpaca : cours US et news' });
    await keysForm.getByLabel('Identifiant de clé (Key ID)').fill(ALPACA.key);
    await keysForm.getByLabel('Clé secrète (Secret Key)').fill('wrongwrongwrong1');
    await keysForm.getByRole('button', { name: 'Enregistrer' }).click();
    await keysForm.getByText('Alpaca refuse ces clés').waitFor();
    await shot('03-alpaca');
    await keysForm.getByLabel('Clé secrète (Secret Key)').fill(ALPACA.secret);
    await keysForm.getByRole('button', { name: 'Enregistrer' }).click();
    await keysForm.getByText('Active').waitFor();
    expect(await page.content()).not.toContain(ALPACA.secret);
    // Given, nothing left to skip.
    expect(await alpaca.getByRole('button', { name: 'Plus tard' }).count()).toBe(0);
    await alpaca.getByRole('button', { name: 'Continuer' }).click();

    // The broker: the Simulation picked, open with the keys; the real account left to the account menu.
    const broker = step('Ton courtier');
    await broker.waitFor();
    await broker.getByRole('radio', { name: /^Compte démo/, checked: true }).waitFor();
    expect(await broker.getByRole('radio', { name: /^Compte réel/ }).isDisabled()).toBe(true);
    await broker.getByRole('radio', { name: /^Simulation/ }).click();
    await broker.getByRole('radio', { name: /^Simulation/, checked: true }).waitFor();
    await shot('04-broker');
    await broker.getByRole('button', { name: 'Continuer' }).click();

    // The limits: the risk of a trade brought down to 0.5 %, kept with its reason.
    const limits = step('Tes limites de risque');
    await limits.getByLabel('Risque de ce trade').fill('0,5');
    await shot('05-limits');
    await limits.getByRole('button', { name: 'Continuer' }).click();
    const data = step('Données et Hermes');
    await data.waitFor();
    const config = (await (await page.request.get(`${url}${API.limits}`)).json()) as LimitConfig;
    expect(config.limits.TRADE_RISK_PCT).toBe(0.5);

    // The sources: Eulerpool's key left for later, Alpaca's given at its own step.
    await data.getByRole('form', { name: 'Fondamentaux (Eulerpool)' }).waitFor();
    expect(await data.getByRole('form', { name: 'Alpaca : cours US et news' }).count()).toBe(0);
    await data.getByText('Pas encore relié').waitFor();
    await shot('06-data');
    await data.getByRole('button', { name: 'Continuer' }).click();

    // The summary, then the desk.
    const ready = step('C’est prêt, Ada.');
    await ready.getByText('Simulation').waitFor();
    expect(await ready.getByRole('definition').allTextContents()).toEqual(['Ada', 'Simulation', '0,5 %', 'Actives', 'Désactivés', 'Pas encore relié']);
    await shot('07-ready');
    const onboarding = (method: string) => page.waitForResponse((answer) => answer.url().endsWith(`${API.prefs}/onboarding`) && answer.request().method() === method);
    // The summary's own PUT (step ready) may still be on its way under load: the one awaited is the last step's.
    const done = page.waitForResponse((answer) => answer.url().endsWith(`${API.prefs}/onboarding`) && answer.request().method() === 'PUT' && (answer.request().postDataJSON() as { step?: string } | null)?.step === 'done');
    await ready.getByRole('button', { name: 'Ouvrir le poste' }).click();
    await page.getByRole('button', { name: 'Achat', exact: true }).waitFor();
    expect(await page.getByRole('dialog', { name: 'Mise en route du poste' }).count()).toBe(0);
    expect((await done).request().postDataJSON()).toEqual({ step: 'done' });

    // Done for good, kept by the engine: a reload opens the desk.
    const read = onboarding('GET');
    await page.reload();
    await read;
    await page.getByRole('button', { name: 'Achat', exact: true }).waitFor();
    await shot('08-desk');
    expect(await page.getByRole('dialog', { name: 'Mise en route du poste' }).count()).toBe(0);

    // The fundamental analysis without Eulerpool's key: in the menu, saying what it needs, leading to Réglages › Données.
    await page.getByRole('button', { name: 'Demander à Hermes' }).click();
    await page.getByRole('button', { name: /Choisir ce que le bouton envoie/ }).click();
    const fundamental = page.getByRole('menuitemradio', { name: /Analyse fondamentale/ });
    await fundamental.getByText('Demande la clé gratuite d’Eulerpool : Réglages › Données').waitFor();
    await shot('09-fundamental-locked');
    await fundamental.click();
    const settings = page.getByRole('form', { name: 'Fondamentaux (Eulerpool)' });
    await settings.waitFor();
    await expect.poll(() => settings.evaluate((form) => form.getBoundingClientRect().top < window.innerHeight), { timeout: 3_000 }).toBe(true);
    await shot('10-settings-data');
    await settings.getByLabel('Clé d’API').fill(EULERPOOL);
    await settings.getByRole('button', { name: 'Enregistrer' }).click();
    await settings.getByText('Active').waitFor();
    // Back on the chart, the analysis is there to pick.
    await page.getByRole('radio', { name: 'Graphique' }).click();
    const bubble = page.getByRole('button', { name: 'Demander à Hermes' });
    if ((await bubble.getAttribute('aria-expanded')) !== 'true') await bubble.click();
    await page.getByRole('button', { name: /Choisir ce que le bouton envoie/ }).click();
    await page.getByRole('menuitemradio', { name: /Analyse fondamentale/ }).getByText('Valorisation, croissance, marges, risques').waitFor();
    await page.getByRole('menuitemradio', { name: /Analyse fondamentale/ }).click();

    // Another browser: the account exists, it asks for the password, nothing else.
    const other = await browser.newContext({ viewport: VIEWPORT, ...TRADER_BROWSER });
    const stranger = await other.newPage();
    await stranger.goto(url);
    await stranger.getByRole('button', { name: 'Ouvrir le poste' }).waitFor();
    expect(await stranger.getByRole('region', { name: 'Bienvenue' }).count()).toBe(0);
    expect((await stranger.request.post(`${url}${API.setup}`, { data: { name: 'Eve', password: 'un mot de passe' } })).status()).toBe(409);
    await other.close();
  });
});
