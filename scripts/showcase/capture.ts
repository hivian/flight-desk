/// <reference lib="dom" />
import { execFileSync } from 'node:child_process';
import { renameSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright';
import { VERSION as CHART_PREFS_VERSION } from '../../web/src/chart/chart-prefs-migrations.ts';
import { CHART_STORAGE_KEY } from '../../web/src/chart/chart-prefs.ts';
import type { IndicatorSetting } from '../../web/src/chart/indicator-catalog.ts';
import { THEME_STORAGE_KEY } from '../../web/src/theme.ts';
import { LANGUAGE_STORAGE_KEY } from '../../web/src/language.ts';
import { MANTRA_READ_KEY, exampleMantra } from '../../web/src/shell/mantra.ts';
import { parisDay } from '../../shared/time.ts';
import { formatPct } from '../../shared/format.ts';
import { isLanguage, setLanguage, t } from '../../shared/i18n.ts';
import { PERIOD_TITLE } from '../../web/src/topbar/periods.ts';
import { LAB_RUN_NAME, monthsBackToSeededWeek } from './seed.ts';

// The desk's language in the pictures and the film (SHOWCASE_LANG=en for the English ones): the labels clicked here are
// read in it too.
export const SHOWCASE_LANG = isLanguage(process.env.SHOWCASE_LANG) ? process.env.SHOWCASE_LANG : 'fr';
setLanguage(SHOWCASE_LANG);
// The demo's own words (drawings, alerts), not the desk's: in the showcase's language too.
export const say = (fr: string, en: string) => (SHOWCASE_LANG === 'en' ? en : fr);

// The showcase's pictures and film, shot on the demo engine (simulated broker, seeded trades): the pictures in the
// light theme, the film in the night one, switched to the day one halfway, from the settings.
// Never confirms an order: the recap is shown, then left.

// The throwaway engine's password: the login screen opens the film and the gallery.
export const DEMO_PASSWORD = 'poste-demo';

export const VIEWPORT = { width: 1600, height: 1000 };
// Pixels per CSS pixel of the still pictures: sharp on a Retina screen.
const STILL_SCALE = 2;
// The stock button's label, up to its symbol: « Valeur : » in French, « Symbol: » in English.
const VALUE_LABEL = new RegExp(`^${t('Valeur : {symbol}, {name}. Changer de valeur', { symbol: '', name: '' }).split(',')[0]}`);
const PLAN_BUTTON = t('Poser une {plan}', { plan: t('Position longue').toLowerCase() });
// The film's name, before its extension: the showcase page plays it.
const FILM = 'flight-desk-demo';
// Out of the chart, so that no crosshair crosses a still picture.
const RESTING_MOUSE = { x: 1590, y: 990 };
// The candles pulled left by a drag, as on TradingView: room on the right for the volume profile and the last bar.
const BREATHING = { from: { x: 1000, y: 500 }, by: 300 };

type Setting = IndicatorSetting;
const line = (name: Setting['name'], params: number[], colors: Setting['colors']): Setting => ({ name, params, colors, width: 1.5, visible: true });
const levels = (values: number[]) => values.map((value) => ({ value, color: 'level' as const, visible: true }));
const MA = line('MA', [20, 50], ['series-1', 'series-4']);
const BOLL = line('BOLL', [20, 2], ['series-5', 'series-1', 'series-5']);
const RSI = { ...line('RSI', [14, 14], ['series-5', 'series-1']), levels: levels([70, 50, 30]) };
const VOLUME_BARS = line('VOLB', [20, 30, 0, 3, 0.25], ['series-4', 'series-1', 'level', 'series-3', 'series-3', 'volume-up', 'volume-down']);
const KDJ = { ...line('KDJ', [9, 3, 3], ['series-5', 'series-1', 'series-4']), levels: levels([80, 50, 20]) };
// Narrow, so that it leaves the last candles readable.
const PROFILE = line('VRVP', [32, 70, 16], ['series-5', 'series-5', 'series-1']);

// `atGate` runs on the login screen, before the password is typed and the desk opened.
// `mantra`: the morning mantra left to show (its day's reading not marked done in the browser), for its own picture.
async function open(browser: Browser, url: string, indicators: Setting[], options: { scale?: number; video?: string; theme?: 'light' | 'dark'; mantra?: boolean; atGate?: (page: Page) => Promise<void> } = {}) {
  const context = await browser.newContext({
    viewport: VIEWPORT,
    deviceScaleFactor: options.scale ?? 1,
    ...(options.video ? { recordVideo: { dir: options.video, size: VIEWPORT } } : {}),
  });
  // The chart's settings come from the engine, which keeps the last context's: this one's go there first, through a
  // session of the API alone, closed again so that the page opens on its login screen.
  const api = (path: string) => new URL(`/api/${path}`, url).href;
  await context.request.post(api('session'), { data: { password: DEMO_PASSWORD } });
  await context.request.put(api('prefs/chart'), { data: { version: CHART_PREFS_VERSION, period: '15m', indicators } });
  await context.request.put(api('prefs/language'), { data: JSON.stringify(SHOWCASE_LANG), headers: { 'content-type': 'application/json' } });
  // A desk long in use: no guide of the first steps over the chart.
  await context.request.put(api('prefs/first-steps'), { data: { done: [], hidden: true } });
  // Off until written: the example, for the mantra's own picture.
  await context.request.put(api('prefs/mantra'), { data: JSON.stringify(options.mantra ? exampleMantra() : ''), headers: { 'content-type': 'application/json' } });
  await context.clearCookies();
  const page = await context.newPage();
  page.on('pageerror', (failure) => console.error('Erreur de la page :', failure.message));
  await page.addInitScript(
    ([prefs, chartKey, themeKey, theme, mantraKey, mantraRead, languageKey, lang]) => {
      if (sessionStorage.getItem('seeded')) return;
      sessionStorage.setItem('seeded', '1');
      localStorage.setItem(chartKey, JSON.stringify(prefs));
      localStorage.setItem(themeKey, theme);
      // The login screen comes before the engine's choice: in the showcase's language from the start.
      localStorage.setItem(languageKey, lang);
      if (mantraRead) localStorage.setItem(mantraKey, mantraRead);
    },
    [{ version: CHART_PREFS_VERSION, period: '15m', indicators }, CHART_STORAGE_KEY, THEME_STORAGE_KEY, options.theme ?? 'light', MANTRA_READ_KEY, options.mantra ? '' : parisDay(Date.now()), LANGUAGE_STORAGE_KEY, SHOWCASE_LANG] as const,
  );
  const opened = Date.now();
  await page.goto(url, { waitUntil: 'networkidle' });
  const gate = page.getByRole('button', { name: t('Ouvrir le poste') });
  await gate.waitFor();
  // The film starts on the login screen: what came before it (a blank page loading) is cut.
  const loadedAfter = (Date.now() - opened) / 1000;
  await options.atGate?.(page);
  await page.getByLabel(t('Mot de passe')).fill(DEMO_PASSWORD);
  await gate.click();
  await page.getByRole('button', { name: PLAN_BUTTON }).waitFor();
  // The chart's settings come from the engine, which keeps the first context's: this one's go there, then the page
  // opens again on them.
  await page.evaluate(
    ([prefs, key]) => fetch(`/api/prefs/${key}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(prefs) }),
    [{ version: CHART_PREFS_VERSION, period: '15m', indicators }, 'chart'] as const,
  );
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: PLAN_BUTTON }).waitFor();
  await page.waitForTimeout(CHART_SETTLE_MS);
  await page.mouse.move(RESTING_MOUSE.x, RESTING_MOUSE.y);
  return { page, context, loadedAfter };
}

async function breathe(page: Page) {
  await page.mouse.move(BREATHING.from.x, BREATHING.from.y);
  await page.mouse.down();
  await page.mouse.move(BREATHING.from.x - BREATHING.by, BREATHING.from.y, { steps: 10 });
  await page.mouse.up();
  await page.mouse.move(RESTING_MOUSE.x, RESTING_MOUSE.y);
}

// The calendar opens on the current month; the seeded trades may sit in the one before.
async function toSeededMonth(page: Page) {
  for (let i = 0; i < monthsBackToSeededWeek(); i++) await page.getByRole('button', { name: t('Mois précédent') }).click();
}

const nav = (page: Page, view: string) => page.getByRole('radio', { name: t(view), exact: true }).first().click();
const heading = (page: Page, title: string | RegExp) => page.getByRole('heading', { name: typeof title === 'string' ? t(title) : title }).first().waitFor();

// The steps the pictures and the film share, each waiting for what it shows. Only the chart's own redraws, which leave
// nothing to wait for, take a fixed pause.
const CHART_SETTLE_MS = 500;

async function openWatchlist(page: Page) {
  await page.getByText(t('Watchlists'), { exact: true }).click();
  await page.getByRole('list', { name: t('Positions en cours') }).waitFor();
}

// The chart's buy button opens the ticket; the bracket choice poses the plan on the chart, sized by the risk.
async function posePlan(page: Page) {
  await page.getByRole('button', { name: t('Achat'), exact: true }).click();
  await page.getByLabel(t('Ordre avec stop et objectif (outil sur le graphique)')).check();
  await page.waitForTimeout(CHART_SETTLE_MS);
}

// The pointer on the plan's box: its figures come out on their chips.
const PLAN_HOVER = { x: VIEWPORT.width - 540, y: 300 };
async function hoverPlan(page: Page) {
  await page.mouse.move(PLAN_HOVER.x, PLAN_HOVER.y, { steps: 20 });
  await page.waitForTimeout(CHART_SETTLE_MS);
}

// The send button opens the recap; it is shown once its confirmation is armed.
async function openRecap(page: Page) {
  await page.getByRole('button', { name: new RegExp(`^${t('Acheter')} \\d+ `) }).click();
  await page.getByRole('button', { name: t("Confirmer l'envoi"), exact: true }).waitFor();
}

// The performance page, scrolled to one of its blocks.
async function openAnalysis(page: Page, block: 'Performance' | 'Calendrier') {
  await nav(page, 'Performance');
  await heading(page, 'Performance');
  if (block === 'Performance') return;
  await page.getByRole('heading', { name: t(block) }).evaluate((h) => h.closest('section')!.scrollIntoView({ block: 'start' }));
  if (block === 'Calendrier') await toSeededMonth(page);
  await page.waitForTimeout(CHART_SETTLE_MS);
}

async function startObservation(page: Page) {
  await nav(page, 'Règles');
  await page.getByRole('button', { name: t('Démarrer') }).click();
  await page.getByRole('button', { name: t("Arrêter l'observation") }).waitFor();
}

// Within the limits: the recap opens without the consent a breach asks for.
async function chooseRisk(page: Page) {
  await page.getByRole('radiogroup', { name: t('Risque') }).getByRole('radio', { name: formatPct(0.25, 2) }).click();
}

// Waits for a condition the engine fulfils a moment after a click, a second at most.
async function expectPoll(condition: () => Promise<boolean>, timeoutMs = 10_000): Promise<void> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (await condition()) return;
    await new Promise((wait) => setTimeout(wait, 100));
  }
  throw new Error('Condition non remplie à temps.');
}

export async function stills(browser: Browser, url: string, out: string): Promise<void> {
  const shot = (page: Page, name: string) => page.mouse.move(RESTING_MOUSE.x, RESTING_MOUSE.y).then(() => page.screenshot({ path: join(out, `${name}.png`) }));
  {
    const { page, context } = await open(browser, url, [MA, BOLL, RSI, VOLUME_BARS], {
      scale: STILL_SCALE,
      atGate: async (gate) => {
        await gate.getByLabel(t('Mot de passe')).fill(DEMO_PASSWORD);
        await shot(gate, '12-connexion');
      },
    });
    await breathe(page);
    await openWatchlist(page);
    await shot(page, '01-graphique-indicateurs');
    await posePlan(page);
    await chooseRisk(page);
    await hoverPlan(page);
    await page.screenshot({ path: join(out, '02-plan-et-ticket.png') });
    await openRecap(page);
    await shot(page, '03-recapitulatif-avant-envoi');
    await page.getByRole('button', { name: t('Revenir au ticket') }).click();
    await context.close();
  }
  {
    const { page, context } = await open(browser, url, [MA, BOLL, RSI, KDJ], { scale: STILL_SCALE });
    await breathe(page);
    await openWatchlist(page);
    await shot(page, '04-oscillateurs');
    await context.close();
  }
  {
    const { page, context } = await open(browser, url, [MA, PROFILE], { scale: STILL_SCALE });
    await breathe(page);
    await shot(page, '05-volume-profile');
    await context.close();
  }
  {
    const { page, context } = await open(browser, url, [MA], { scale: STILL_SCALE });
    const pictures = [
      ['Performance', '06-analyse-performance'],
      ['Calendrier', '08-calendrier'],
    ] as const;
    for (const [tab, name] of pictures) {
      await openAnalysis(page, tab);
      await shot(page, name);
    }
    await nav(page, 'Trades');
    await heading(page, 'Trades');
    await page.getByRole('row').filter({ hasText: 'MC' }).first().waitFor();
    await shot(page, '07-trades');
    await startObservation(page);
    await shot(page, '11-limites-mois-observation');
    await page.getByRole('button', { name: t("Arrêter l'observation") }).click();
    await context.close();
  }
  {
    // A price alert posed from the chart's menu, its settings open.
    const { page, context } = await open(browser, url, [MA, VOLUME_BARS], { scale: STILL_SCALE });
    await breathe(page);
    // The chart's price pane: its first canvas; the alert goes a third of the way down, right of the candles' middle.
    const box = (await page.locator('canvas').first().boundingBox())!;
    const at = { x: box.x + box.width * 0.6, y: Math.round(box.y + box.height * 0.3) };
    await page.mouse.click(at.x, at.y, { button: 'right' });
    await page.getByRole('menu', { name: t('Menu du graphique') }).getByRole('menuitem', { name: new RegExp(`^${t('Créer une alerte à {price}', { price: '' })}\\d`) }).click();
    // Through the page, which holds the session.
    const alerts = () => page.evaluate(() => fetch('/api/price-alerts').then((r) => r.json() as Promise<unknown[]>));
    await expectPoll(async () => (await alerts()).length === 1);
    await page.mouse.dblclick(at.x, at.y);
    const dialog = page.getByRole('dialog', { name: t('Alerte de prix') });
    await dialog.waitFor();
    await dialog.getByLabel(t('Message')).fill(say('Cassure du range, revoir le plan', 'Range breakout, review the plan'));
    await shot(page, '13-alerte-prix');
    await context.close();
  }
  {
    // Bitcoin at the ticket: bought at the market for an amount, no stop to tick.
    const { page, context } = await open(browser, url, [MA, VOLUME_BARS], { scale: STILL_SCALE });
    await breathe(page);
    await page.keyboard.type('BTC');
    await page.getByRole('option', { name: /Bitcoin/ }).click();
    await page.getByRole('button', { name: new RegExp(`${VALUE_LABEL.source}BTC\\.USD`) }).waitFor();
    await page.getByRole('button', { name: t('Achat'), exact: true }).click();
    const ticket = page.getByRole('radiogroup', { name: t("Type d'ordre") });
    await ticket.waitFor();
    await ticket.getByRole('radio', { name: t('Marché') }).click();
    await page.getByLabel(t('Montant ({currency})', { currency: 'USD' })).fill('100');
    await page.getByText(/au dernier cours/).waitFor();
    await shot(page, '15-bitcoin');
    await context.close();
  }
  {
    // The object tree: a support, a zone and a trend line on the stock shown, one of them hidden, and a set of them saved,
    // posed through the page's own session as the chart would save them.
    const { page, context } = await open(browser, url, [MA, VOLUME_BARS], { scale: STILL_SCALE });
    await breathe(page);
    const symbol = (await page.getByRole('button', { name: VALUE_LABEL }).first().getAttribute('aria-label'))!.replace(new RegExp(`${VALUE_LABEL.source}([A-Z0-9.!]+).*$`), '$1');
    const names = { support: say('Support du range', 'Range support'), zone: say('Zone de vente', 'Sell zone'), middle: say('Milieu du range', 'Range midpoint'), set: say('Range de novembre', 'November range') };
    await page.evaluate(async ([stock, names]) => {
      const bars = (await fetch(`/api/bars?symbol=${encodeURIComponent(stock)}&period=15m`).then((r) => r.json())) as { time: number; high: number; low: number; close: number }[];
      if (!Array.isArray(bars) || bars.length === 0) throw new Error(`Pas de bougies pour ${stock}`);
      const at = (back: number) => bars[Math.max(0, bars.length - 1 - back)]!;
      const low = Math.min(...bars.slice(-120).map((b) => b.low));
      const high = Math.max(...bars.slice(-120).map((b) => b.high));
      const put = (drawing: Record<string, unknown>) =>
        fetch(`/api/drawings/${String(drawing.id)}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ symbol: stock, text: null, ...drawing }) });
      await put({ id: crypto.randomUUID(), tool: 'horizontalRayLine', points: [{ timestamp: at(90).time, value: low }], name: names.support });
      await put({ id: crypto.randomUUID(), tool: 'rect', points: [{ timestamp: at(80).time, value: high }, { timestamp: at(20).time, value: high - (high - low) * 0.15 }], name: names.zone, style: { extend: 'right', text: names.zone, textAlign: 'left', textBaseline: 'top' } });
      await put({ id: crypto.randomUUID(), tool: 'segment', points: [{ timestamp: at(110).time, value: low }, { timestamp: at(10).time, value: at(10).close }] });
      await put({ id: crypto.randomUUID(), tool: 'horizontalStraightLine', points: [{ timestamp: at(60).time, value: (high + low) / 2 }], name: names.middle, hidden: true });
      await fetch('/api/drawing-sets', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: names.set, symbol: stock, lastPrice: at(0).close }) });
    }, [symbol, names] as const);
    await page.reload({ waitUntil: 'networkidle' });
    await page.getByRole('button', { name: PLAN_BUTTON }).waitFor();
    await breathe(page);
    await page.getByRole('radiogroup', { name: t('Colonne de droite') }).getByRole('radio', { name: t('Objets') }).click();
    await page.getByText(say('Range de novembre', 'November range')).waitFor();
    await page.waitForTimeout(CHART_SETTLE_MS);
    await shot(page, '14-arbre-des-objets');
    // Left as the other pictures expect the chart: no drawing, no set.
    await page.evaluate(async (stock) => {
      await fetch(`/api/drawings?symbol=${encodeURIComponent(stock)}`, { method: 'DELETE' });
      const sets = (await fetch('/api/drawing-sets').then((r) => r.json())) as { id: string }[];
      for (const set of sets) await fetch(`/api/drawing-sets/${set.id}`, { method: 'DELETE' });
    }, symbol);
    await context.close();
  }
  {
    // Hermes' bubble opened: his Elliott analysis of NVDA in the desk's shape, its technical reading folded.
    const { page, context } = await open(browser, url, [MA, VOLUME_BARS], { scale: STILL_SCALE });
    await breathe(page);
    await page.keyboard.type('NVDA');
    await page.getByRole('option', { name: /Nvidia/ }).click();
    await page.getByRole('button', { name: new RegExp(`${VALUE_LABEL.source}NVDA`) }).waitFor();
    await page.getByRole('button', { name: t('Demander à Hermes') }).click();
    await page.getByText(t('Niveaux'), { exact: true }).waitFor();
    await page.waitForTimeout(CHART_SETTLE_MS);
    await shot(page, '17-analyse-ia');
    await context.close();
  }
  {
    // The lab: the run Hermes traded alone, its curve, its figures, its chart and its trades.
    const { page, context } = await open(browser, url, [MA], { scale: STILL_SCALE });
    await nav(page, 'Labo');
    await page.getByRole('radio', { name: new RegExp(LAB_RUN_NAME) }).click();
    await heading(page, LAB_RUN_NAME);
    // The run's own page at the top of the screen: its figures, its curves and its chart in view.
    await page.getByRole('heading', { name: LAB_RUN_NAME }).evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await page.waitForTimeout(CHART_SETTLE_MS * 2);
    await shot(page, '18-labo');
    await context.close();
  }
  {
    // The morning mantra, as the desk's first opening of the day shows it, with the example offered in Settings.
    const { page, context } = await open(browser, url, [MA, VOLUME_BARS], { scale: STILL_SCALE, mantra: true });
    const mantra = page.getByRole('dialog', { name: t('Mantra du matin') });
    await mantra.waitFor();
    // Its questions, each with its yes or no.
    await mantra.getByRole('radiogroup').first().waitFor();
    await shot(page, '16-mantra');
    await context.close();
  }
}

// A caption over the film, in the showcase's language: what the step shows, read at a glance. A popover, in the top
// layer: raised again at each caption, it stays above the dialogs opened since. Null puts it away. `spoken`: words said
// aloud, as a subtitle over two lines at most.
export async function caption(page: Page, text: string | null, spoken = false) {
  await page.evaluate(([text, spoken]) => {
    let box = document.getElementById('showcase-caption');
    if (!box) {
      box = document.createElement('div');
      box.id = 'showcase-caption';
      box.popover = 'manual';
      box.style.cssText =
        'inset:auto;left:50%;bottom:36px;transform:translateX(-50%);margin:0;border:0;padding:12px 26px;border-radius:12px;' +
        'background:rgba(8,12,18,.9);color:#fff;font-family:inherit;font-weight:600;font-size:26px;line-height:1.3;' +
        'letter-spacing:.01em;white-space:nowrap;outline:1px solid rgba(255,255,255,.16);' +
        'box-shadow:0 8px 32px rgba(0,0,0,.45);pointer-events:none';
      document.body.append(box);
    }
    if (box.matches(':popover-open')) box.hidePopover();
    Object.assign(box.style, spoken ? { whiteSpace: 'normal', width: '1150px', textAlign: 'center', fontSize: '24px', fontWeight: '500' } : { whiteSpace: 'nowrap', width: '', textAlign: '', fontSize: '26px', fontWeight: '600' });
    box.textContent = text ?? '';
    if (text) box.showPopover();
  }, [text, spoken] as const);
}

// The film's last card, over the whole page: the logo, what the desk is, where to find it.
export async function endCard(page: Page, lines: { title: string; tagline: string; link: string }) {
  await page.evaluate((lines) => {
    const card = document.createElement('div');
    card.popover = 'manual';
    card.style.cssText =
      'inset:0;width:100vw;height:100vh;max-width:none;max-height:none;margin:0;border:0;padding:0;display:grid;place-content:center;' +
      'justify-items:center;gap:18px;background:rgba(8,12,18,.94);color:#fff;font-family:inherit;text-align:center';
    const logo = document.createElement('img');
    logo.src = '/logo.svg';
    logo.style.cssText = 'width:120px;height:120px';
    const title = document.createElement('div');
    title.textContent = lines.title;
    title.style.cssText = 'font-size:64px;font-weight:800;letter-spacing:.06em;text-transform:uppercase';
    const tagline = document.createElement('div');
    tagline.textContent = lines.tagline;
    tagline.style.cssText = 'font-size:28px;color:#c9d1d6';
    const link = document.createElement('div');
    link.textContent = lines.link;
    link.style.cssText = 'margin-top:10px;font-size:26px;font-weight:600;color:#52d3ea';
    card.append(logo, title, tagline, link);
    document.body.append(card);
    card.showPopover();
  }, lines);
}

// The film, unhurried and captioned: each step says what it shows, then holds a moment. Returns its file, where the
// app is drawn, how long it runs, and where the tour of the desk starts, past the login (seconds into the file).
export async function film(browser: Browser, url: string, out: string): Promise<{ file: string; start: number; seconds: number; tour: number }> {
  const openedAt = Date.now();
  const { page, context, loadedAfter } = await open(browser, url, [MA, BOLL, RSI, VOLUME_BARS], {
    video: out,
    theme: 'dark',
    atGate: async (gate) => {
      await gate.getByLabel(t('Mot de passe')).pressSequentially(DEMO_PASSWORD, { delay: 70 });
      await gate.waitForTimeout(700);
    },
  });
  await breathe(page);
  const hold = (seconds: number) => page.waitForTimeout(seconds * 1000);
  const glide = (x: number, y: number) => page.mouse.move(x, y, { steps: 30 });

  const tour = (Date.now() - openedAt) / 1000;
  await caption(page, say('Ton compte IBKR en direct : graphique, positions, ordres', 'Your IBKR account, live: chart, positions, orders'));
  await glide(700, 380);
  await glide(1150, 330);
  // Both among the favourites the bar shows, named by their title.
  await page.getByRole('radio', { name: PERIOD_TITLE['1h'], exact: true }).click();
  await hold(1.5);
  await page.getByRole('radio', { name: PERIOD_TITLE['15m'], exact: true }).click();
  await page.mouse.move(RESTING_MOUSE.x, RESTING_MOUSE.y);
  await openWatchlist(page);
  await hold(2.5);

  await caption(page, say('1 · Le plan sur le graphique : entrée, stop, objectif', '1 · Plan on the chart: entry, stop, target'));
  await posePlan(page);
  await hoverPlan(page);
  await hold(3.5);
  await caption(page, say('2 · La quantité suit le risque choisi', '2 · The size follows the risk you choose'));
  await chooseRisk(page);
  await hold(3.5);
  await openRecap(page);
  await caption(page, say('3 · Tout ce qui est en jeu, avant l’envoi', '3 · Everything at stake, before you send'));
  await hold(4.5);
  await page.getByRole('button', { name: t('Revenir au ticket') }).click();
  await page.getByRole('button', { name: t("Fermer l'ordre") }).click();

  await caption(page, say('4 · Hermes, l’analyste IA, lit le même graphique', '4 · Hermes, the AI analyst, reads the same chart'));
  await page.mouse.move(RESTING_MOUSE.x, RESTING_MOUSE.y);
  await page.keyboard.type('NVDA', { delay: 90 });
  await page.getByRole('option', { name: /Nvidia/ }).click();
  await page.getByRole('button', { name: new RegExp(`${VALUE_LABEL.source}NVDA`) }).waitFor();
  await hold(1);
  await page.getByRole('button', { name: t('Demander à Hermes') }).click();
  await page.getByText(t('Niveaux'), { exact: true }).waitFor();
  await hold(5.5);
  await page.getByRole('button', { name: t('Fermer la fenêtre de Hermes') }).click();

  await openAnalysis(page, 'Performance');
  await caption(page, say('5 · Tes résultats, tels qu’IBKR les relève', '5 · Your results, as IBKR reports them'));
  await hold(4);
  await caption(page, say('6 · Le calendrier des gains et des pertes', '6 · The P&L calendar'));
  await openAnalysis(page, 'Calendrier');
  await hold(3.5);
  await nav(page, 'Règles');
  await heading(page, 'Règles');
  // The limits themselves at the top, the observation month above them out of view.
  await page.getByRole('heading', { name: t('Limites de risque') }).evaluate((h) => h.scrollIntoView({ block: 'start' }));
  await caption(page, say('7 · Des limites vérifiées à chaque ordre', '7 · Limits checked on every order'));
  await hold(4);

  await caption(page, null);
  await endCard(page, {
    title: 'Flight Desk',
    tagline: say('Le poste de trading libre pour Interactive Brokers', 'The open-source trading desk for Interactive Brokers'),
    link: 'github.com/hivian/flight-desk',
  });
  await hold(4.5);

  const video = page.video()!;
  const seconds = (Date.now() - openedAt) / 1000 - loadedAfter;
  await context.close();
  const file = join(out, `${FILM}.webm`);
  renameSync(await video.path(), file);
  return { file, start: loadedAfter, seconds, tour };
}

// The project's own ffmpeg (ffmpeg-static), a path or null where it has no build for the machine.
const ffmpegStatic = createRequire(import.meta.url)('ffmpeg-static') as string | null;
const works = (command: string, args: string[]) => {
  try {
    execFileSync(command, args, { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};

// The machine's ffmpeg, or the project's own (ffmpeg-static) when it has none.
const ffmpegPath = () => (works('ffmpeg', ['-version']) ? 'ffmpeg' : ffmpegStatic);
const H264 = ['-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', '-preset', 'slow', '-movflags', '+faststart'];

// A film from the app drawn on, as a silent MP4 that QuickTime reads, from `start` seconds in.
export function toMp4(webm: string, start: number): string {
  const ffmpeg = ffmpegPath();
  if (!ffmpeg) {
    console.warn('Pas de ffmpeg : la vidéo reste en WebM.');
    return webm;
  }
  const mp4 = webm.replace(/\.webm$/, '.mp4');
  execFileSync(
    ffmpeg,
    ['-hide_banner', '-loglevel', 'error', '-y', '-ss', String(start), '-i', webm, ...H264, mp4],
    { stdio: 'inherit' },
  );
  rmSync(webm);
  return mp4;
}

// Two films made one, as a silent MP4: `first` from its `from` second, `seconds` long, then `then` from its own `from`
// to its end, a short fade between them.
const FADE_S = 0.6;
export function joinFilms(first: { file: string; from: number; seconds: number }, then: { file: string; from: number }, mp4: string): string {
  const ffmpeg = ffmpegPath();
  if (!ffmpeg) throw new Error('Pas de ffmpeg : impossible de joindre les films.');
  // A constant rate, as the fade wants it, set last: the WebM's own is variable.
  const same = 'setpts=PTS-STARTPTS,fps=25,format=yuv420p';
  execFileSync(
    ffmpeg,
    [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-ss', String(first.from), '-t', String(first.seconds), '-i', first.file,
      '-ss', String(then.from), '-i', then.file,
      '-filter_complex', `[0:v]${same}[a];[1:v]${same}[b];[a][b]xfade=transition=fade:duration=${FADE_S}:offset=${(first.seconds - FADE_S).toFixed(2)}[v]`,
      '-map', '[v]', ...H264, mp4,
    ],
    { stdio: 'inherit' },
  );
  return mp4;
}

// The architecture's picture, cut from the showcase page itself.
export async function architecturePicture(browser: Browser, index: string, file: string): Promise<void> {
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: STILL_SCALE });
  const page = await context.newPage();
  await page.goto(pathToFileURL(index).href, { waitUntil: 'networkidle' });
  const box = (await page.locator('#architecture').boundingBox())!;
  const margin = 32;
  await page.screenshot({ path: file, fullPage: true, clip: { x: box.x - margin, y: box.y, width: box.width + 2 * margin, height: box.height } });
  await context.close();
}

// Sound allowed without a gesture: the voice film's microphone is a stream the showcase plays into.
export const launch = () => chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
