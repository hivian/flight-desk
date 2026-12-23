/// <reference lib="dom" />
import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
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
import { deskDay } from '../../shared/time.ts';
import { formatPct } from '../../shared/format.ts';
import { LAB_ENABLED } from '../../shared/lab.ts';
import { DEFAULT_LIMIT_CONFIG } from '../../shared/risk.ts';
import { isLanguage, setLanguage, t } from '../../shared/i18n.ts';
import { LAB_RUN_NAME, monthsBackToSeededWeek } from './seed.ts';

// The desk's language in the pictures and the film (SHOWCASE_LANG=en for the English ones): the labels clicked here are
// read in it too.
export const SHOWCASE_LANG = isLanguage(process.env.SHOWCASE_LANG) ? process.env.SHOWCASE_LANG : 'fr';
setLanguage(SHOWCASE_LANG);
// The demo's own words (drawings, alerts), not the desk's: in the showcase's language too.
export const say = (fr: string, en: string) => (SHOWCASE_LANG === 'en' ? en : fr);

// The showcase's pictures, shot on the demo engine (the Simulation on the fake Alpaca's generated prices, seeded
// trades), in the dark theme, the site's and the film's. Never confirms an order: the recap is shown, then left.

// The throwaway engine's password: the login screen opens the gallery.
export const DEMO_PASSWORD = 'poste-demo';

export const VIEWPORT = { width: 1600, height: 1000 };
// Pixels per CSS pixel of the still pictures: sharp on a Retina screen.
const STILL_SCALE = 2;
// The stock button's label, up to its symbol: « Valeur : » in French, « Symbol: » in English.
const VALUE_LABEL = new RegExp(`^${t('Valeur : {symbol}, {name}. Changer de valeur', { symbol: '', name: '' }).split(',')[0]}`);
const PLAN_BUTTON = t('Poser une {plan}', { plan: t('Position longue').toLowerCase() });
// Out of the chart, so that no crosshair crosses a still picture.
const RESTING_MOUSE = { x: 1590, y: 990 };
// The candles pulled left by a drag, as on TradingView: room on the right for the volume profile and the last bar.
const BREATHING = { from: { x: 1000, y: 500 }, by: 300 };

type Setting = IndicatorSetting;
const line = (name: Setting['name'], params: number[], colors: Setting['colors']): Setting => ({ name, params, colors, width: 1.5, visible: true });
const levels = (values: number[]) => values.map((value) => ({ value, color: 'level' as const, visible: true }));
export const MA = line('MA', [20, 50], ['series-1', 'series-4']);
const BOLL = line('BOLL', [20, 2], ['series-5', 'series-1', 'series-5']);
const RSI = { ...line('RSI', [14, 14], ['series-5', 'series-1']), levels: levels([70, 50, 30]) };
export const VOLUME_BARS = line('VOLB', [20, 30, 0, 3, 0.25], ['series-4', 'series-1', 'level', 'series-3', 'series-3', 'volume-up', 'volume-down']);
const KDJ = { ...line('KDJ', [9, 3, 3], ['series-5', 'series-1', 'series-4']), levels: levels([80, 50, 20]) };
// Narrow, so that it leaves the last candles readable.
export const PROFILE = line('VRVP', [150, 70, 16], ['profile', 'profile', 'profile-poc']);

// The demo's prices are generated, never Alpaca's: where the desk names their source (the quote tag by the stock, the
// account's annunciator), the pictures and the film say demo prices instead, so that none passes for a real quote.
// It has no report dates either: said in two words, not as something the Simulation lacks (it reads them from Eulerpool).
const DEMO_LABELS: Record<string, string> = {
  [t('Différé 15 min')]: say('Cours de démo', 'Demo prices'),
  [t('différé 15 min')]: say('cours de démo', 'demo prices'),
  [t('Résultats : n. d.')]: say('Pas de résultats', 'No reports'),
};
export const labelDemoPrices = (page: Page) =>
  page.addInitScript((labels: Record<string, string>) => {
    const relabel = (root: Node) => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const label = labels[node.nodeValue?.trim() ?? ''];
        if (label !== undefined) node.nodeValue = label;
      }
    };
    new MutationObserver((changes) => {
      for (const change of changes) {
        if (change.type === 'characterData') relabel(change.target.parentNode ?? change.target);
        for (const node of change.addedNodes) relabel(node);
      }
    }).observe(document, { subtree: true, childList: true, characterData: true });
  }, DEMO_LABELS);

// `atGate` runs on the login screen, before the password is typed and the desk opened.
// `mantra`: the morning mantra left to show (its day's reading not marked done in the browser), for its own picture.
async function open(browser: Browser, url: string, indicators: Setting[], options: { scale?: number; mantra?: boolean; atGate?: (page: Page) => Promise<void> } = {}) {
  const context = await browser.newContext({
    viewport: VIEWPORT,
    deviceScaleFactor: options.scale ?? 1,
  });
  // The chart's settings come from the engine, which keeps the last context's: this one's go there first, through a
  // session of the API alone, closed again so that the page opens on its login screen.
  const api = (path: string) => new URL(`/api/${path}`, url).href;
  await context.request.post(api('session'), { data: { password: DEMO_PASSWORD } });
  await context.request.put(api('prefs/chart'), { data: { version: CHART_PREFS_VERSION, period: '15m', indicators } });
  await context.request.put(api('prefs/language'), { data: JSON.stringify(SHOWCASE_LANG), headers: { 'content-type': 'application/json' } });
  // Off until written: the example, for the mantra's own picture.
  await context.request.put(api('prefs/mantra'), { data: JSON.stringify(options.mantra ? exampleMantra() : ''), headers: { 'content-type': 'application/json' } });
  await context.clearCookies();
  const page = await context.newPage();
  page.on('pageerror', (failure) => console.error('Erreur de la page :', failure.message));
  await labelDemoPrices(page);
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
    [{ version: CHART_PREFS_VERSION, period: '15m', indicators }, CHART_STORAGE_KEY, THEME_STORAGE_KEY, 'dark', MANTRA_READ_KEY, options.mantra ? '' : deskDay(Date.now()), LANGUAGE_STORAGE_KEY, SHOWCASE_LANG] as const,
  );
  await page.goto(url, { waitUntil: 'networkidle' });
  const gate = page.getByRole('button', { name: t('Ouvrir le poste') });
  await gate.waitFor();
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
  return { page, context };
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
  await page.getByLabel(t('Ordre avec stop et objectif')).check();
  await page.waitForTimeout(CHART_SETTLE_MS);
}

// The pointer on the plan's box: its figures come out on their chips.
const PLAN_HOVER = { x: VIEWPORT.width - 540, y: 190 };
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
async function openAnalysis(page: Page, block: 'Performance' | 'Par setup' | 'Calendrier') {
  await nav(page, 'Performance');
  await heading(page, 'Performance');
  if (block === 'Performance') return;
  // The setups' section has no anchor under the page's sticky tabs: centred, its heading stays in view.
  await page.getByRole('heading', { name: t(block) }).evaluate((h, at) => h.closest('section')!.scrollIntoView({ block: at }), block === 'Par setup' ? ('center' as const) : ('start' as const));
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
    // The same entry at a limit, until cancelled, its stop trailing by a percent.
    await page.getByRole('dialog', { name: t('Ordre'), exact: true }).getByRole('radio', { name: t('Limite'), exact: true }).click();
    await page.getByRole('radiogroup', { name: t('Validité') }).getByRole('radio', { name: t('À révocation') }).click();
    await page.getByRole('checkbox', { name: new RegExp(`^${t('Stop suiveur')}`) }).check();
    await page.getByRole('radiogroup', { name: t('Distance du stop suiveur') }).getByRole('radio', { name: t('Écart en %') }).click();
    await shot(page, '22-stop-suiveur');
    await context.close();
  }
  {
    const { page, context } = await open(browser, url, [MA, BOLL, RSI, KDJ], { scale: STILL_SCALE });
    await breathe(page);
    await openWatchlist(page);
    await shot(page, '04-oscillateurs');
    // The scanner in the list's place: Alpaca's movers, the day's largest rises in the US.
    await page.getByRole('button', { name: t('Changer de watchlist') }).click();
    await page.getByRole('menuitemradio', { name: new RegExp(`^${t('Scanner')}`) }).click();
    const found = page.getByRole('list', { name: t('Résultats du scan') });
    await found.getByRole('listitem').first().waitFor();
    // Each logo in, or its initials in its place.
    await found.evaluate((list) => Promise.all([...list.querySelectorAll('img')].map((img) => img.decode().catch(() => undefined))));
    await page.waitForTimeout(CHART_SETTLE_MS);
    await shot(page, '20-scanner');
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
      ['Par setup', '21-setups'],
      ['Calendrier', '08-calendrier'],
    ] as const;
    for (const [tab, name] of pictures) {
      await openAnalysis(page, tab);
      await shot(page, name);
    }
    await nav(page, 'Trades');
    await heading(page, 'Trades');
    await page.getByRole('row').filter({ hasText: 'MSFT' }).first().waitFor();
    await shot(page, '07-trades');
    await startObservation(page);
    // The month's own section, as its link in the page's row brings it: what it measures, and Hermes' review at the end.
    await page.getByRole('navigation', { name: t('Parties de la page') }).getByRole('link', { name: t("Mois d'observation") }).click();
    await page.waitForTimeout(CHART_SETTLE_MS * 2);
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
    // Only once an hourly bar closes past it, not on a touch.
    await dialog.getByLabel(t('Condition')).selectOption('1h');
    await shot(page, '13-alerte-prix');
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
    // His notes on the stock come in after the window scrolled to its end, and push it under the question field.
    await page.getByRole('button', { name: t('Faire un plan') }).last().scrollIntoViewIfNeeded();
    await shot(page, '17-analyse-ia');
    await context.close();
  }
  if (LAB_ENABLED) {
    // The lab: the run Hermes traded alone, its curve, its figures, its chart and its trades.
    const { page, context } = await open(browser, url, [MA], { scale: STILL_SCALE });
    await nav(page, 'Labo');
    await page.getByRole('radio', { name: new RegExp(LAB_RUN_NAME) }).click();
    await heading(page, LAB_RUN_NAME);
    // The run's own page at the top of the screen: its figures, its curves and its chart in view. Its scroller alone:
    // scrollIntoView would also move the frame above it, the top bar going off the screen.
    await page.getByRole('heading', { name: LAB_RUN_NAME }).evaluate((el) => {
      let box = el.parentElement!;
      while (!/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement!;
      box.scrollTop += el.getBoundingClientRect().top - box.getBoundingClientRect().top;
    });
    await page.waitForTimeout(CHART_SETTLE_MS * 2);
    await shot(page, '18-labo');
    await context.close();
  }
  {
    // The morning mantra, as the desk's first opening of the day shows it, with the example offered in Settings.
    const { page, context } = await open(browser, url, [MA, VOLUME_BARS], { scale: STILL_SCALE, mantra: true });
    const mantra = page.getByRole('dialog', { name: t('Mantra du matin') });
    await mantra.waitFor();
    await shot(page, '16-mantra');
    await context.close();
  }
  {
    // The day's lock: four trades sent today, the lock turned on in the Rules, a fifth entry held in the ticket. Last, as
    // it leaves orders and the lock behind.
    const { page, context } = await open(browser, url, [MA, VOLUME_BARS], { scale: STILL_SCALE });
    const shown = (await page.getByRole('button', { name: VALUE_LABEL }).first().getAttribute('aria-label'))!.replace(new RegExp(`${VALUE_LABEL.source}([A-Z0-9.!]+).*$`), '$1');
    const sent = await page.evaluate(
      async ([symbols, reason]) => {
        for (const symbol of symbols) {
          const bars = (await fetch(`/api/bars?symbol=${symbol}&period=1D`).then((r) => r.json())) as { close: number }[];
          const last = bars.at(-1)!.close;
          // Whole prices: on every US stock's tick.
          const price = (share: number) => Math.round(last * share);
          const order = { kind: 'bracket', clientOrderId: crypto.randomUUID(), mode: 'paper', symbol, side: 'LONG', orderType: 'LMT', entry: price(0.97), stop: price(0.95), target: price(1.03), qty: 1 };
          const placed = await fetch('/api/orders', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(order) });
          if (!placed.ok) return `${symbol} : ${await placed.text()}`;
        }
        const lock = await fetch('/api/limits', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'DAY_LOCK', value: 1, reason }) });
        return lock.ok ? null : await lock.text();
      },
      [['AAPL', 'MSFT', 'NVDA', 'AMZN', 'META'].filter((symbol) => symbol !== shown).slice(0, DEFAULT_LIMIT_CONFIG.limits.TRADES_PER_DAY), say('Quatre trades par jour, pas un de plus', 'Four trades a day, not one more')] as const,
    );
    if (sent) throw new Error(`Verrou du jour : ${sent}`);
    await page.reload({ waitUntil: 'networkidle' });
    await page.getByRole('button', { name: PLAN_BUTTON }).waitFor();
    await breathe(page);
    await posePlan(page);
    await chooseRisk(page);
    await page.getByText(new RegExp(t('Verrou du jour'))).first().waitFor();
    // The ticket's limits in view, above its send bar: the day's trades past theirs.
    await page.getByRole('heading', { name: t('Limites'), exact: true }).evaluate((h) => h.closest('section')!.scrollIntoView({ block: 'start' }));
    await shot(page, '23-verrou-du-jour');
    await context.close();
  }
}

// A caption over the film, in the showcase's language: what the step shows, read at a glance. A popover, in the top
// layer: raised again at each caption, it stays above the dialogs opened since. Null puts it away. `spoken`: words said
// aloud, as a subtitle over two lines at most, left of Hermes' voice bar.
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
    Object.assign(box.style, { left: spoken ? '43%' : '50%' }, spoken ? { whiteSpace: 'normal', width: '1150px', textAlign: 'center', fontSize: '24px', fontWeight: '500' } : { whiteSpace: 'nowrap', width: '', textAlign: '', fontSize: '26px', fontWeight: '600' });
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
