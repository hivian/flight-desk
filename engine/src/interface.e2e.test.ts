/// <reference lib="dom" />
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type Locator, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { VERSION as CHART_PREFS_VERSION } from '../../web/src/chart/chart-prefs-migrations.ts';
import { openDatabase, type Db } from './db/database.ts';
import type { buildServer } from './server.ts';
import { ScriptedBroker, serveDesk, serveSimulation, simulationOn } from './test-fixtures.ts';
import { createDesk } from './desk.ts';
import { createDeskVoice } from './voice/desk-voice.ts';
import { TRADER_BROWSER, mantraRead } from './browser-fixtures.ts';
import { createAnalysisStore } from './analysis/analysis-store.ts';
import { createRulesStore } from './coaching/rules-store.ts';
import { createExecutionStore } from './trades/execution-store.ts';
import { createNewsFeed, PUSH_DELAY_MS } from './news/news-feed.ts';
import { createDeskAuth, setDeskPassword } from './settings/desk-auth.ts';
import { fillEvent } from './trades/fill-events.ts';
import { createPushFeed } from './http.ts';
import { API, STREAM_EVENT } from '../../shared/api.ts';
import { createCompanyStore } from './fundamentals/company.ts';
import { createFundamentalsStore } from './fundamentals/fundamentals-store.ts';
import type { BrokerExecution } from './broker/gateway.ts';
import type { PriceAlert } from '../../shared/schemas.ts';
import { noticeOf, type Notice } from '../../shared/notices.ts';
import { addDays, deskDay } from '../../shared/time.ts';

// The chart, the panes, the menus and the pages in a real browser, against the built interface served by the engine
// on the Simulation (the fake Alpaca, US stocks), and on the IBKR double for what only an IBKR account has. Run with
// `npm run test:e2e`, which builds the interface first.
const RUN = process.env.E2E_TESTS === '1';
const WEB_ROOT = fileURLToPath(new URL('../../dist/web', import.meta.url));
const TEST_MS = 30_000;
const STEP_TIMEOUT_MS = 10_000;
const VIEWPORT = { width: 1440, height: 900 };
const WIDE_VIEWPORT = { width: 1600, height: 900 };
const CHART_PREFS = 'flight-desk:chart';
// What the chart settles in before it is read: data loaded, panes laid out.
// How long a double click is given to open its dialog: the page renders it on its next frame, a slow runner later.
const DIALOG_WAIT_MS = 2_000;
const SETTLE_MS = 800;
// The share of pixels a still chart may change: a pixel's shift at the left edge, not a rescale.
const STILL_SHARE = 0.02;
// A dialog slides in as it opens (desk-dialog, styles.css).
const DIALOG_OPENING_MS = 200;
// The least height of a control for a finger, Apple's and Google's advice.
const FINGER_PX = 44;

type Rect = { top: number; left: number; width: number; height: number };
type Setting = { name: string; params: number[]; colors: string[]; width: number; visible: boolean; levels?: unknown[]; hiddenLines?: number[]; collapsed?: boolean };

const setting = (name: string, params: number[], colors: string[], extra: Partial<Setting> = {}): Setting => ({ name, params, colors, width: 1.5, visible: true, ...extra });
const RSI = setting('RSI', [14, 14], ['series-5', 'series-1'], { levels: [70, 50, 30].map((value) => ({ value, color: 'level', visible: true })) });
const MACD = setting('MACD', [12, 26, 9], ['series-3', 'series-2']);
const MA = setting('MA', [20, 50], ['series-1', 'series-2']);
const PROFILE = setting('VRVP', [24, 70, 30], ['series-4', 'series-4', 'series-1']);

describe.skipIf(!RUN)('interface in the browser', { timeout: TEST_MS }, () => {
  let browser: Browser;
  let db: Db;
  let app: ReturnType<typeof buildServer>;
  let url: string;
  let page: Page;
  // The account the test runs on: the Simulation, or the IBKR double in the block that needs it.
  let ibkr = false;

  // The chart settings a page opens with, written once: a reload keeps what the page changed since.
  // The chart's buy or sell button, then the trade with its tool: the plan on the chart, sized, decided.
  async function trade(side: 'Achat' | 'Vente' = 'Achat') {
    await page.getByRole('button', { name: side, exact: true }).click();
    await page.getByLabel("Ordre avec stop et objectif").check();
  }

  async function open(indicators: Setting[] = [], extra: Record<string, unknown> = {}) {
    await page.addInitScript(
      ([key, prefs]) => {
        if (sessionStorage.getItem('seeded')) return;
        sessionStorage.setItem('seeded', '1');
        localStorage.setItem(key, JSON.stringify(prefs));
      },
      [CHART_PREFS, { version: CHART_PREFS_VERSION, period: '15m', indicators, ...extra }] as const,
    );
    await page.goto(url);
    await page.getByRole('button', { name: 'Achat', exact: true }).waitFor();
    await page.waitForTimeout(SETTLE_MS);
    await page.mouse.move(5, 5);
  }

  const stored = <T>(field: string) => page.evaluate(([key, f]) => JSON.parse(localStorage.getItem(key) ?? '{}')[f], [CHART_PREFS, field] as const) as Promise<T>;
  // The panes of the chart, from the top: the prices first, then each indicator's.
  const panes = () =>
    page.evaluate(() => {
      const seen = new Map<number, { top: number; left: number; width: number; height: number }>();
      for (const canvas of document.querySelectorAll('canvas')) {
        const { top, left, width, height } = canvas.getBoundingClientRect();
        // The time axis is 22 px high; a folded pane keeps 30.
        if (width > 300 && height >= 28 && !seen.has(top)) seen.set(top, { top, left, width, height });
      }
      return [...seen.values()].sort((a, b) => a.top - b.top);
    }) as Promise<Rect[]>;
  // How many pixels of a theme colour the canvases of a pane hold.
  const pixels = (pane: Rect, token: string) =>
    page.evaluate(
      ([area, name]) => {
        // The production build shortens #ffffff to #fff.
        const raw = getComputedStyle(document.documentElement).getPropertyValue(`--color-${name}`).trim();
        const hex = raw.length === 4 ? `#${raw.slice(1).split('').map((d) => d + d).join('')}` : raw;
        const want = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
        let count = 0;
        for (const canvas of document.querySelectorAll('canvas')) {
          const box = canvas.getBoundingClientRect();
          if (box.top !== area.top || box.width !== area.width) continue;
          const { data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height);
          for (let i = 0; i < data.length; i += 4) {
            if (data[i + 3]! > 200 && Math.abs(data[i]! - want[0]!) + Math.abs(data[i + 1]! - want[1]!) + Math.abs(data[i + 2]! - want[2]!) < 30) count++;
          }
        }
        return count;
      },
      [pane, token] as const,
    );
  // The first row from the top where a pane's canvases show this colour, in a column of the page.
  // The first row of a pane, from the top (or from the bottom), where a colour shows at a column.
  // `above`: scanning up from just over this row (a page y), for the next line up.
  const rowOf = (pane: Rect, token: string, x: number, fromBottom = false, above: number | null = null) =>
    page.evaluate(
      ([area, name, column, upwards, start]) => {
        // The production build shortens #ffffff to #fff.
        const raw = getComputedStyle(document.documentElement).getPropertyValue(`--color-${name}`).trim();
        const hex = raw.length === 4 ? `#${raw.slice(1).split('').map((d) => d + d).join('')}` : raw;
        const want = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
        for (const canvas of document.querySelectorAll('canvas')) {
          const box = canvas.getBoundingClientRect();
          if (box.top !== area.top || box.width !== area.width) continue;
          const scale = canvas.width / box.width;
          const ctx = canvas.getContext('2d')!;
          const bottom = start === null ? box.height - 1 : start - box.top;
          for (let i = 0; i < box.height; i++) {
            const y = upwards ? bottom - i : i;
            if (y < 0) break;
            // Two columns 3 px apart: a dashed line (3 px of colour, 3 of grey) has its colour in one of them, wherever
            // its dashes start, which moves with the chart's left edge.
            for (const dx of [0, 3]) {
              const [r, g, b, a] = ctx.getImageData(Math.round((column + dx - box.left) * scale), Math.round(y * scale), 1, 1).data;
              // 100: the volume profile's value area, washed at 45 %, still counts.
              if (a! > 100 && Math.abs(r! - want[0]!) + Math.abs(g! - want[1]!) + Math.abs(b! - want[2]!) < 60) return box.top + y;
            }
          }
        }
        return null;
      },
      [pane, token, x, fromBottom, above] as const,
    );
  // The rightmost column of a pane where a colour shows on a row: a button at a line's end.
  const columnOf = (pane: Rect, token: string, y: number) =>
    page.evaluate(
      ([area, name, row]) => {
        const raw = getComputedStyle(document.documentElement).getPropertyValue(`--color-${name}`).trim();
        const hex = raw.length === 4 ? `#${raw.slice(1).split('').map((d) => d + d).join('')}` : raw;
        const want = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
        for (const canvas of document.querySelectorAll('canvas')) {
          const box = canvas.getBoundingClientRect();
          if (box.top !== area.top || box.width !== area.width) continue;
          const scale = canvas.width / box.width;
          const ctx = canvas.getContext('2d')!;
          for (let x = box.width - 1; x >= 0; x--) {
            const [r, g, b, alpha] = ctx.getImageData(Math.round(x * scale), Math.round((row - box.top) * scale), 1, 1).data;
            if (alpha! > 200 && Math.abs(r! - want[0]!) + Math.abs(g! - want[1]!) + Math.abs(b! - want[2]!) < 40) return box.left + x;
          }
        }
        return null;
      },
      [pane, token, y] as const,
    );
  // The share of pixels that differ clearly between two screenshots of the same size, compared in the page.
  const changedShare = (before: Buffer, after: Buffer) =>
    page.evaluate(
      async ([a, b]) => {
        const read = async (base64: string) => {
          // Decoded in the page without fetch: the desk's CSP lets images, not requests, read data: URLs.
          const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
          const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
          const canvas = new OffscreenCanvas(image.width, image.height);
          const ctx = canvas.getContext('2d')!;
          ctx.drawImage(image, 0, 0);
          return ctx.getImageData(0, 0, image.width, image.height).data;
        };
        const [x, y] = await Promise.all([read(a), read(b)]);
        let changed = 0;
        for (let i = 0; i < x.length; i += 4) if (Math.abs(x[i]! - y[i]!) + Math.abs(x[i + 1]! - y[i + 1]!) + Math.abs(x[i + 2]! - y[i + 2]!) > 60) changed++;
        return changed / (x.length / 4);
      },
      [before.toString('base64'), after.toString('base64')] as const,
    );
  // A line of the chart double-clicked where it is now, until a dialog opens: the quotes keep moving and the
  // price axis follows them, so a row measured even a moment before may sit a few pixels off; a double click that
  // misses a line does nothing, and is made again.
  // ponytail: three tries; seen missing on CI's runners only, the cause not pinned down. Look again if it ever needs more.
  // dialog: the one awaited by name, when another (the order ticket) is already open.
  const dblclickLine = async (pane: Rect, token: string, x: number, { fromBottom = false, dy = 0, dialog = '' } = {}) => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const row = await rowOf(pane, token, x, fromBottom);
      expect(row, `no ${token} line at x=${x}`).not.toBeNull();
      await page.mouse.dblclick(x, row! + dy);
      const opened = page.getByRole('dialog', dialog ? { name: dialog } : {}).first();
      if (await opened.waitFor({ timeout: DIALOG_WAIT_MS }).then(() => true, () => false)) return;
      await page.mouse.move(5, 5);
    }
  };
  // The dialog's title once it has opened, given a moment to; null when none opens.
  const dialogTitle = async () => {
    const dialog = page.getByRole('dialog');
    await dialog.first().waitFor({ timeout: DIALOG_WAIT_MS }).catch(() => undefined);
    return (await dialog.count()) ? (await dialog.innerText()).split('\n')[0]!.trim() : null;
  };

  beforeAll(async () => {
    if (!existsSync(`${WEB_ROOT}/index.html`)) throw new Error(`Interface absente de ${WEB_ROOT} : lance npm run build.`);
    browser = await chromium.launch();
  });
  afterAll(() => browser?.close());

  beforeEach(async () => {
    db = openDatabase(':memory:');
    ibkr = false;
    // Followed from the start: the fills the tests record are the desk's, not an older history.
    ({ app, url } = await serveSimulation(db, WEB_ROOT));
    page = await browser.newPage({ viewport: VIEWPORT, ...TRADER_BROWSER });
    await mantraRead(page);
    // A step that waits gives up before the test does: its failure names the step, not the test's timeout.
    page.setDefaultTimeout(STEP_TIMEOUT_MS);
  });
  afterEach(async ({ task }) => {
    // E2E_FAILURES=<folder>: the screen as it was when a test failed (CI keeps it with the run).
    const failures = process.env.E2E_FAILURES;
    if (failures && task.result?.errors?.length) {
      mkdirSync(failures, { recursive: true });
      await page.screenshot({ path: join(failures, `${task.name.slice(0, 80).replace(/[^\w-]+/g, '-')}-${Date.now()}.png`) });
    }
    await page.close();
    if (app.server.listening) await app.close();
  });

  it('leaves the chart empty when the broker gives no bars, and says it loads while retrying', async () => {
    let refused = true;
    await page.route(/\/api\/bars\?/, async (route) => {
      if (refused) return route.fulfill({ status: 502, contentType: 'application/json', body: '{"error":"IBKR refuse les bougies."}' });
      await new Promise((resolve) => setTimeout(resolve, 600));
      return route.continue();
    });
    await open();
    const failed = page.getByRole('alert').filter({ hasText: 'IBKR refuse les bougies.' });
    await failed.waitFor();
    refused = false;
    await failed.getByRole('button', { name: 'Réessayer' }).click();
    await failed.getByRole('button', { name: 'Chargement…' }).waitFor();
    await failed.waitFor({ state: 'detached' });
  });

  it('poses a short plan from the rail without moving the chart, and takes it off with Backspace', async () => {
    // The chart's bars kept still: its live stream is asked without them.
    await page.route(/\/api\/live\/stream/, (route) => route.continue({ url: route.request().url().split('?')[0] }));
    await open();
    const [prices] = await panes();
    const candlesLeft = { x: prices!.left, y: prices!.top, width: prices!.width / 2, height: prices!.height };
    const before = await page.screenshot({ clip: candlesLeft });

    await page.getByRole('button', { name: 'Plan de trade : tous les outils' }).click();
    await page.getByRole('menuitemradio', { name: 'Position courte' }).click();
    await page.mouse.move(5, 5);
    await page.waitForTimeout(SETTLE_MS);
    // Posed from the bar, the tool leaves the order's window closed: the bar's button says which side is on.
    await page.getByRole('button', { name: 'Retirer la position courte' }).waitFor();
    const after = await page.screenshot({ clip: candlesLeft });
    // A rescale moves most of the candles; klinecharts' own settling may still shift the edge ones by a pixel.
    expect(await changedShare(before, after)).toBeLessThan(STILL_SHARE);

    const entry = await rowOf(prices!, 'set', prices!.left + prices!.width - 40);
    expect(entry).not.toBeNull();
    await page.mouse.click(prices!.left + prices!.width - 40, entry! + 1);
    await page.getByText('Plan sélectionné : Retour arrière pour le retirer').waitFor();
    await page.keyboard.press('Backspace');
    await page.getByRole('button', { name: 'Poser une position courte', exact: true }).waitFor();
  });

  it("keeps the end of Hermes' answer in view with the plan it offers, and takes that plan off with a ticket closed unsent", async () => {
    const analyses = createAnalysisStore(db);
    const asked = analyses.create({ symbol: 'AAPL', period: '1D', kind: 'standard', session: 'regular', question: '', indicators: [], visible: null }, Date.now());
    const answer = Array.from({ length: 60 }, (_, i) => `Paragraphe ${i + 1} de la lecture du graphique.`).join('\n\n');
    analyses.record(asked.id, { answer, bias: 'haussier', chosenIndicators: [], drawingIds: [], plan: { entry: 230, stop: 220, target: 250, invalidation: 'Clôture sous 220.' } }, Date.now());
    try {
      await open();
      await page.getByTitle(/^Demander à Hermes|Hermes a répondu/).first().click();
      const plan = page.getByRole('button', { name: 'Faire un plan' });
      await plan.waitFor();
      await page.waitForTimeout(SETTLE_MS);
      // The conversation's room shrinks once it is at its end, as when his notes on the stock load above it: here by the
      // question's field, made taller.
      await page.getByLabel('Question à Hermes').evaluate((field) => (field.style.height = '200px'));
      await page.waitForTimeout(SETTLE_MS);
      const seen = await plan.evaluate((button) => {
        const { x, y, width, height } = button.getBoundingClientRect();
        return document.elementFromPoint(x + width / 2, y + height / 2) === button;
      });
      expect(seen).toBe(true);
      await plan.click();
      await page.getByRole('button', { name: 'Retirer la position longue' }).waitFor();
      await page.getByRole('button', { name: "Fermer l'ordre" }).click();
      await page.getByRole('button', { name: 'Poser une position longue', exact: true }).waitFor();
    } finally {
      analyses.remove(asked.id);
    }
  });

  it("takes the trade tool its box drew off the chart once the ticket closes unsent; keeps one posed first, and a sent order's lines", async () => {
    await open();
    const posed = page.getByRole('button', { name: 'Retirer la position longue' });
    const free = page.getByRole('button', { name: 'Poser une position longue', exact: true });
    const box = page.getByLabel('Ordre avec stop et objectif');
    const closeTicket = () => page.getByRole('button', { name: "Fermer l'ordre" }).click();
    // Ticked in the ticket, then the ticket closed without sending: the plan its box drew goes with it.
    await trade();
    await posed.waitFor();
    await closeTicket();
    await free.waitFor();

    // Posed from the chart first, the ticket opened ticked and closed: the trader's plan stays.
    await page.getByRole('button', { name: 'Plan de trade : tous les outils' }).click();
    await page.getByRole('menuitemradio', { name: 'Position longue' }).click();
    await posed.waitFor();
    await page.getByRole('button', { name: 'Achat', exact: true }).click();
    expect(await box.isChecked()).toBe(true);
    await closeTicket();
    await page.waitForTimeout(SETTLE_MS);
    expect(await posed.isVisible()).toBe(true);

    // Sent: the order's stop line crosses the whole chart at the plan's stop, where the plan's box, after the last
    // candle, does not reach.
    await page.mouse.move(5, 5);
    await page.waitForTimeout(SETTLE_MS);
    const [prices] = await panes();
    const middle = prices!.left + prices!.width / 2;
    const stopRow = await rowOf(prices!, 'critical', prices!.left + prices!.width - 40);
    expect(stopRow).not.toBeNull();
    // The quotes move on and the axis with them: a few pixels either way.
    const lineAtStop = async () => {
      const row = await rowOf(prices!, 'critical', middle, true, stopRow! + 4);
      return row !== null && row >= stopRow! - 4;
    };
    expect(await lineAtStop()).toBe(false);
    await page.getByRole('button', { name: 'Achat', exact: true }).click();
    // A new order: at the market, sized by half a percent of the capital.
    const send = page.getByRole('button', { name: /^Acheter / });
    expect(await send.textContent()).toMatch(/^Acheter \d+ [A-Z]+ au marché$/);
    expect(await page.getByRole('radiogroup', { name: 'Risque' }).getByRole('radio').nth(1).isChecked()).toBe(true);
    await send.click();
    const confirm = page.getByRole('button', { name: "Confirmer l'envoi" });
    await confirm.waitFor();
    // The ticket ignores a confirmation this soon after opening its summary (Ticket.tsx).
    await page.waitForTimeout(700);
    await confirm.click();
    await page.getByRole('status').filter({ hasText: /^Achat envoyé/ }).first().waitFor();
    await page.mouse.move(5, 5);
    await expect.poll(lineAtStop).toBe(true);
  });

  it('moves a level of the plan alone by its line, and the whole plan by its entry', async () => {
    await open();
    await trade();
    await page.mouse.move(5, 5);
    await page.waitForTimeout(SETTLE_MS);
    const [pane] = await panes();
    const x = pane!.left + pane!.width - 40;
    const order = page.getByRole('dialog', { name: 'Ordre' });
    const value = async (name: RegExp) => Number((await order.getByRole('textbox', { name }).inputValue()).replace(/\s/g, '').replace(',', '.'));
    const before = { entry: await value(/^Entrée/), stop: await value(/^Stop/), target: await value(/^Objectif/) };
    const drag = async (row: number, by: number) => {
      await page.mouse.move(x, row);
      await page.mouse.down();
      await page.mouse.move(x, row + by, { steps: 8 });
      await page.mouse.up();
    };
    // The stop's line pulled down: the stop alone follows.
    const stopRow = await rowOf(pane!, 'critical', x);
    expect(stopRow).not.toBeNull();
    await drag(stopRow!, 30);
    await expect.poll(() => value(/^Stop/)).toBeLessThan(before.stop);
    expect(await value(/^Entrée/)).toBe(before.entry);
    expect(await value(/^Objectif/)).toBe(before.target);
    // The entry pulled up: the whole plan goes with it.
    const entryRow = await rowOf(pane!, 'set', x);
    expect(entryRow).not.toBeNull();
    await drag(entryRow!, -30);
    await expect.poll(() => value(/^Entrée/)).toBeGreaterThan(before.entry);
    expect(await value(/^Objectif/)).toBeGreaterThan(before.target);
  });

  it('keeps the drawings and the plan on the chart through a change of theme', async () => {
    await open();
    const symbol = (await page.getByRole('button', { name: /^Valeur :/ }).getAttribute('aria-label'))!.match(/^Valeur : ([^,]+),/)![1]!;
    const bars = (await (await fetch(`${url}/api/bars?symbol=${symbol}&period=15m`)).json()) as { time: number; close: number; low: number }[];
    const last = bars.at(-1)!;
    // A horizontal line just under the last candles, left of where the plan's box will sit.
    const drawing = { id: crypto.randomUUID(), symbol, tool: 'horizontalStraightLine', points: [{ timestamp: last.time, value: last.low * 0.995 }], text: null };
    await fetch(`${url}/api/drawings/${drawing.id}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(drawing) });
    await page.reload();
    await page.waitForTimeout(SETTLE_MS);
    await trade();
    await page.mouse.move(5, 5);
    await page.waitForTimeout(SETTLE_MS);

    // The line across the chart in the drawings' teal, the plan's entry in its box on the right in the plan's cyan.
    const onChart = async () => {
      const [prices] = await panes();
      return {
        line: await rowOf(prices!, 'series-4', prices!.left + 60),
        plan: await rowOf(prices!, 'set', prices!.left + prices!.width - 40),
      };
    };
    const before = await onChart();
    expect(before.line).not.toBeNull();
    expect(before.plan).not.toBeNull();

    await page.getByRole('button', { name: 'Réglages' }).click();
    await page.getByRole('radiogroup', { name: 'Thème' }).getByRole('radio', { name: 'Clair' }).click();
    await page.getByRole('radio', { name: 'Graphique' }).click();
    await page.mouse.move(5, 5);
    await page.waitForTimeout(SETTLE_MS);
    const after = await onChart();
    expect(after.line).not.toBeNull();
    expect(after.plan).not.toBeNull();
  });

  it('folds a pane down to its legend, the others sharing the height, and draws nothing in it', async () => {
    await open([{ ...RSI, collapsed: true }, MACD]);
    const [, rsi, macd] = await panes();
    expect(rsi!.height).toBeLessThanOrEqual(32);
    expect(macd!.height).toBeGreaterThan(100);
    expect(await pixels(rsi!, 'series-5')).toBe(0);
  });

  it('brings a hidden indicator back whole from its folded pane, and opens no settings on two clicks on a legend button', async () => {
    await open([MACD, { ...RSI, collapsed: true }]);
    const state = async () => (await stored<Setting[]>('indicators')).filter((s) => s.name === 'RSI').map((s) => [s.visible, s.collapsed ?? false])[0];
    // The legend row of the RSI pane: name, then the chevron, up, eye, settings and cross buttons.
    const button = async (at: number) => {
      const pane = (await panes())[2]!;
      const spot = { x: pane.left + at, y: pane.top + 13 };
      await page.mouse.move(spot.x, spot.y - 40);
      await page.waitForTimeout(200);
      await page.mouse.move(spot.x, spot.y, { steps: 6 });
      await page.waitForTimeout(300);
      return spot;
    };
    const eye = await button(130);
    await page.mouse.click(eye.x, eye.y);
    await page.waitForTimeout(SETTLE_MS);
    expect(await state()).toEqual([false, true]);
    // Hidden in a folded pane, the eye brings it back whole: shown, unfolded, its white line drawn again.
    await page.mouse.click(eye.x, eye.y);
    await page.waitForTimeout(SETTLE_MS);
    expect(await state()).toEqual([true, false]);
    const rsi = (await panes())[2]!;
    expect(rsi.height).toBeGreaterThan(100);
    expect(await pixels(rsi, 'series-5')).toBeGreaterThan(0);
    // Folded again, two quick clicks on the eye: hidden then back, the panes laid out again in between, no settings.
    const chevron = await button(89);
    await page.mouse.click(chevron.x, chevron.y);
    await page.waitForTimeout(SETTLE_MS);
    expect(await state()).toEqual([true, true]);
    const foldedEye = await button(130);
    await page.mouse.dblclick(foldedEye.x, foldedEye.y);
    await page.waitForTimeout(SETTLE_MS + DIALOG_OPENING_MS);
    expect(await dialogTitle()).toBeNull();
    expect(await state()).toEqual([true, false]);
  });

  it('draws the ATR / ADR stop lines on the price, by the ADR by default and by the ATR when chosen', async () => {
    await open([setting('VOLSTOP', [1, 20, 1.5], ['series-4', 'series-1'])]);
    const [prices] = await panes();
    expect(await pixels(prices!, 'series-4')).toBeGreaterThan(0);
    expect(await pixels(prices!, 'series-1')).toBeGreaterThan(0);
    // The band between the long stop (below) and the short one (above), in pixels at the chart's middle.
    const band = async (pane: Rect) => {
      const x = pane.left + pane.width / 2;
      return (await rowOf(pane, 'series-4', x))! - (await rowOf(pane, 'series-1', x))!;
    };
    const adrBand = await band(prices!);
    // By the ATR: written where the page reads its settings from, the engine, then the page reloaded.
    await page.evaluate(
      async ([url, version, indicator]) => {
        const current = await fetch(url).then((r) => r.json());
        await fetch(url, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...current, version, indicators: [indicator] }) });
      },
      [`${API.prefs}/chart`, CHART_PREFS_VERSION, setting('VOLSTOP', [0, 14, 1.5], ['series-4', 'series-1'])] as const,
    );
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForTimeout(SETTLE_MS);
    await page.mouse.move(5, 5);
    const [atrPrices] = await panes();
    expect(await rowOf(atrPrices!, 'series-4', atrPrices!.left + atrPrices!.width / 2)).not.toBeNull();
    // A 15-minute ATR is a far shorter distance than a daily range: the stops close in on the candles, which the price
    // axis fits (rows alone would not tell, the axis following the lines).
    expect(await band(atrPrices!)).toBeLessThan(adrBand * 0.75);
  });

  it('draws an indicator line plain, or dotted when set so: fewer of its pixels lit', async () => {
    await open([setting('MA', [20], ['series-1'])]);
    const plain = await pixels((await panes())[0]!, 'series-1');
    // The same chart with its line dotted, written where the page reads its settings from: the engine.
    await page.evaluate(
      async ([url, version, indicator]) => {
        const current = await fetch(url).then((r) => r.json());
        await fetch(url, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...current, version, indicators: [indicator] }) });
      },
      [`${API.prefs}/chart`, CHART_PREFS_VERSION, { ...setting('MA', [20], ['series-1']), dashes: ['dotted'] }] as const,
    );
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForTimeout(SETTLE_MS);
    await page.mouse.move(5, 5);
    const dotted = await pixels((await panes())[0]!, 'series-1');
    expect(plain).toBeGreaterThan(0);
    expect(dotted).toBeGreaterThan(0);
    expect(dotted).toBeLessThan(plain * 0.75);
  });

  it('draws Williams fractals as diamonds above the highs and below the lows', async () => {
    await open([setting('FRACTALS', [2], ['series-1', 'series-2'])]);
    const [prices] = await panes();
    expect(await pixels(prices!, 'series-1')).toBeGreaterThan(0);
    expect(await pixels(prices!, 'series-2')).toBeGreaterThan(0);
  });

  it('shares the height between the indicator panes, in the order of the list', async () => {
    await open([RSI, MACD]);
    const [prices, first, second] = await panes();
    expect(first!.height).toBeGreaterThan(100);
    expect(Math.abs(first!.height - second!.height)).toBeLessThanOrEqual(1);
    expect(prices!.height).toBeGreaterThan(first!.height + second!.height);
    // The RSI first: its white line sits in the upper pane.
    expect(await pixels(first!, 'series-5')).toBeGreaterThan(0);
    expect(await pixels(second!, 'series-5')).toBe(0);
    // The window shrunk: the panes shrink with the chart, the prices keep more than half of it.
    await page.setViewportSize({ width: 1024, height: 700 });
    await page.waitForTimeout(SETTLE_MS);
    const [narrowPrices, narrowFirst, narrowSecond] = await panes();
    expect(narrowFirst!.height).toBeLessThan(first!.height);
    expect(narrowPrices!.height).toBeGreaterThan(narrowFirst!.height + narrowSecond!.height);
  });

  it('gives the chart the whole screen without its indicators, and brings them back with what was drawn on them', async () => {
    await open([RSI]);
    const symbol = (await page.getByRole('button', { name: /^Valeur :/ }).getAttribute('aria-label'))!.match(/^Valeur : ([^,]+),/)![1]!;
    const line = { id: crypto.randomUUID(), symbol, tool: 'horizontalStraightLine', points: [{ timestamp: Date.now(), value: 60 }], text: null, pane: 'pane_rsi' };
    await fetch(`${url}/api/drawings/${line.id}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(line) });
    await page.reload();
    await page.waitForTimeout(SETTLE_MS);
    const [, rsi] = await panes();
    const drawn = () => rowOf(rsi!, 'series-4', rsi!.left + 60);
    expect(await drawn()).not.toBeNull();

    await page.getByRole('button', { name: 'Plein écran' }).click();
    await page.waitForTimeout(SETTLE_MS);
    expect(await page.locator('main').boundingBox()).toEqual({ x: 0, y: 0, ...page.viewportSize()! });
    expect(await panes()).toHaveLength(1);
    expect((await stored<Setting[]>('indicators')).map((each) => each.name)).toEqual(['RSI']);

    await page.keyboard.press('Escape');
    await page.waitForTimeout(SETTLE_MS);
    expect(await panes()).toHaveLength(2);
    expect(await drawn()).not.toBeNull();
  });

  it("opens an indicator's settings on a double click, and hides then shows one of its lines live", async () => {
    await open([MA, RSI]);
    const [prices, rsi] = await panes();
    await page.mouse.dblclick(rsi!.left + 200, rsi!.top + rsi!.height / 2);
    expect(await dialogTitle()).toContain('RSI');
    const average = page.getByRole('checkbox', { name: 'Moyenne' });
    const orange = () => pixels(rsi!, 'series-1');
    expect(await orange()).toBeGreaterThan(0);
    await average.uncheck();
    await page.waitForTimeout(300);
    expect(await orange()).toBe(0);
    await average.check();
    await page.waitForTimeout(300);
    expect(await orange()).toBeGreaterThan(0);
    await page.getByRole('button', { name: 'Valider' }).click();

    // On the price pane, the double click has to land on a line.
    await dblclickLine(prices!, 'series-1', prices!.left + 400);
    expect(await dialogTitle()).toContain('Moyennes mobiles');
    await page.keyboard.press('Escape');
    await page.mouse.dblclick(prices!.left + 400, prices!.top + 20);
    expect(await dialogTitle()).toBeNull();
  });

  it('hides one moving average from its box, and brings back one taken off', async () => {
    await open([MA]);
    const [prices] = await panes();
    await dblclickLine(prices!, 'series-1', prices!.left + 400);
    const orange = () => pixels(prices!, 'series-1');
    expect(await orange()).toBeGreaterThan(0);
    await page.getByRole('checkbox', { name: 'Afficher la période 1' }).uncheck();
    await page.waitForTimeout(300);
    expect(await orange()).toBe(0);

    await page.getByRole('button', { name: 'Retirer la période 2' }).click();
    await page.getByRole('button', { name: /Ajouter une moyenne \(50\)/ }).click();
    await page.getByRole('button', { name: 'Valider' }).click();
    const [setting] = await stored<{ params: number[]; hiddenLines?: number[] }[]>('indicators');
    expect(setting).toMatchObject({ params: [20, 50], hiddenLines: [0] });
  });

  it('draws a Fibonacci retracement between its points, set from its window, and a trend-based extension', async () => {
    await open();
    const [prices] = await panes();
    const pick = async (label: string) => {
      await page.getByRole('button', { name: 'Canaux et Fibonacci : tous les outils' }).click();
      await page.getByRole('menuitem', { name: label }).or(page.getByRole('menuitemradio', { name: label })).first().click();
    };
    const at = (x: number, y: number) => ({ x: prices!.left + prices!.width * x, y: prices!.top + prices!.height * y });
    await pick('Retracement de Fibonacci');
    const a = at(0.2, 0.8);
    const b = at(0.45, 0.25);
    await page.mouse.click(a.x, a.y);
    await page.mouse.click(b.x, b.y);
    await page.waitForTimeout(400);

    await page.mouse.dblclick(a.x + 20, Math.round(a.y) + 0.5);
    expect(await dialogTitle()).toBe('Retracement de Fibonacci');
    await page.getByRole('radiogroup', { name: 'Prolonger les lignes' }).getByRole('radio', { name: 'À droite' }).click();
    await page.getByRole('button', { name: 'Valider' }).click();
    expect(await stored<{ fib: { retracement: { extend: string } } }>('drawing')).toMatchObject({ fib: { retracement: { extend: 'right' } } });

    await pick('Extension de Fibonacci basée sur la tendance');
    for (const [x, y] of [[0.5, 0.7], [0.65, 0.3], [0.75, 0.5]] as const) await page.mouse.click(at(x, y).x, at(x, y).y);
    const symbol = (await page.getByRole('button', { name: /^Valeur :/ }).getAttribute('aria-label'))!.match(/^Valeur : ([^,]+),/)![1]!;
    const saved = async () => ((await (await fetch(`${url}/api/drawings?symbol=${symbol}`)).json()) as { tool: string }[]).map((d) => d.tool).sort();
    await expect.poll(saved).toEqual(['fibExtension', 'fibRetracement']);

    // Armed, a first point placed, Escape: the tool lets go, the clicks after draw nothing.
    await pick('Retracement de Fibonacci');
    await page.mouse.click(at(0.3, 0.6).x, at(0.3, 0.6).y);
    await page.keyboard.press('Escape');
    for (const [x, y] of [[0.35, 0.4], [0.4, 0.5]] as const) await page.mouse.click(at(x, y).x, at(x, y).y);
    await page.waitForTimeout(400);
    expect(await saved()).toEqual(['fibExtension', 'fibRetracement']);
  });

  type Drawn = { id: string; tool: string; text: string | null; name?: string; hidden?: boolean; locked?: boolean; dash?: string; points: { value: number }[] };
  const drawnOn = async (symbol: string) => (await (await fetch(`${url}${API.drawings}?symbol=${symbol}`)).json()) as Drawn[];
  const armTool = async (group: string, label: string) => {
    await page.getByRole('button', { name: `${group} : tous les outils` }).click();
    await page.getByRole('menuitemradio', { name: label, exact: true }).click();
  };

  it('works a drawing from the object tree, and brings a set of drawings back once they are cleared', async () => {
    await open();
    const symbol = await shownSymbol();
    const [prices] = await panes();
    await armTool('Lignes', 'Ligne horizontale');
    await page.mouse.click(prices!.left + prices!.width / 2, prices!.top + prices!.height * 0.4);
    await expect.poll(async () => (await drawnOn(symbol)).length).toBe(1);
    await page.getByRole('radio', { name: 'Objets' }).click();
    const row = page.getByRole('listitem').filter({ has: page.getByRole('button', { name: /^Trait :/ }) });
    const only = async () => (await drawnOn(symbol))[0];

    await row.getByRole('button', { name: 'Masquer' }).click();
    await expect.poll(async () => (await only())?.hidden).toBe(true);
    await row.getByRole('button', { name: 'Afficher' }).click();
    await row.getByRole('button', { name: 'Verrouiller' }).click();
    await row.getByRole('button', { name: /^Trait : / }).click();
    await row.getByRole('button', { name: 'Renommer' }).click();
    const naming = page.getByRole('dialog', { name: 'Renommer le tracé' });
    await naming.getByRole('textbox').fill('Support du mois');
    await naming.getByRole('button', { name: 'Renommer' }).click();
    await row.getByText('Support du mois').waitFor();
    await expect.poll(async () => { const { hidden, locked, dash, name } = (await only())!; return { hidden: hidden ?? false, locked, dash, name }; }).toEqual({ hidden: false, locked: true, dash: 'dashed', name: 'Support du mois' });

    // Saved as a set, taken off, applied again: the same line at the same price.
    const price = (await only())!.points[0]!.value;
    await page.getByRole('button', { name: `Enregistrer ceux de ${symbol}…` }).click();
    const saving = page.getByRole('dialog', { name: `Enregistrer les tracés de ${symbol}` });
    await saving.getByRole('textbox').fill('Semaine');
    await saving.getByRole('button', { name: 'Enregistrer' }).click();
    const set = page.getByRole('listitem').filter({ hasText: 'Semaine' });
    await set.waitFor();
    await row.getByRole('button', { name: 'Supprimer' }).click();
    await page.getByText('Aucun tracé sur ce graphique.').waitFor();
    await expect.poll(async () => (await drawnOn(symbol)).length).toBe(0);
    await set.getByRole('button', { name: 'Appliquer' }).click();
    await expect.poll(async () => (await drawnOn(symbol)).map((d) => [d.tool, d.points[0]!.value])).toEqual([['horizontalStraightLine', price]]);
    await set.getByRole('button', { name: 'Supprimer' }).click();
    await page.getByText('Aucun jeu enregistré.').waitFor();
  });

  it('copies a drawing beside itself with Cmd+C and Cmd+V, and writes a note on the chart', async () => {
    await open();
    const symbol = await shownSymbol();
    const [prices] = await panes();
    const at = (x: number, y: number) => [prices!.left + prices!.width * x, Math.round(prices!.top + prices!.height * y)] as const;
    await armTool('Lignes', 'Ligne horizontale');
    await page.mouse.click(...at(0.5, 0.4));
    await expect.poll(async () => (await drawnOn(symbol)).length).toBe(1);
    await page.waitForTimeout(300);
    await page.mouse.click(...at(0.3, 0.4));
    await page.keyboard.press('ControlOrMeta+c');
    await page.keyboard.press('ControlOrMeta+v');
    await expect.poll(async () => (await drawnOn(symbol)).length).toBe(2);
    const [first, second] = (await drawnOn(symbol)).map((d) => d.points[0]!.value).sort((a, b) => b - a);
    expect(second!).toBeLessThan(first!);

    await armTool('Annotations', 'Annotation');
    await page.mouse.click(...at(0.6, 0.6));
    const writing = page.getByRole('dialog').filter({ has: page.getByRole('textbox') });
    await writing.getByRole('textbox').fill('Gap à combler');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await drawnOn(symbol)).find((d) => d.tool === 'simpleAnnotation')?.text).toBe('Gap à combler');
  });

  it('saves the screen as a layout and brings it back whole: the stock, the unit and the indicators', async () => {
    await open([RSI]);
    const symbol = await shownSymbol();
    const layouts = page.getByRole('button', { name: 'Mises en page', exact: true });
    await layouts.click();
    await page.getByRole('button', { name: 'Enregistrer la mise en page…' }).click();
    const naming = page.getByRole('dialog', { name: 'Nouvelle mise en page' });
    await naming.getByRole('textbox').fill('Swing');
    await naming.getByRole('button', { name: 'Enregistrer' }).click();

    // Another stock, another unit, no indicator.
    const other = ['MSFT', 'NVDA'].find((s) => s !== symbol)!;
    await pickStock(other);
    await expect.poll(shownSymbol).toBe(other);
    await page.getByRole('radio', { name: '1 heure', exact: true }).click();
    const [prices] = await panes();
    await page.mouse.click(prices!.left + prices!.width / 2, prices!.top + prices!.height / 2, { button: 'right' });
    await page.getByRole('menuitem', { name: /^Retirer tous les indicateurs/ }).click();
    await expect.poll(() => stored<unknown[]>('indicators')).toEqual([]);

    await layouts.click();
    await page.getByRole('button', { name: /^Swing/ }).click();
    await expect.poll(shownSymbol).toBe(symbol);
    await expect.poll(async () => [await stored<string>('period'), (await stored<{ name: string }[]>('indicators')).map((i) => i.name)]).toEqual(['15m', ['RSI']]);
    // Taken off the list, the screen as it is.
    await layouts.click();
    await page.getByRole('button', { name: 'Supprimer la mise en page Swing' }).click();
    await page.getByText(/^Aucune pour l’instant\. Une mise en page garde/).waitFor();
    expect(await shownSymbol()).toBe(symbol);
  });

  it('hides every amount behind the eye of the bar, after a reload too, and leaves the prices to read', async () => {
    await open();
    const blurred = () => page.evaluate(() => [...document.querySelectorAll('.money')].filter((each) => each.checkVisibility()).map((each) => getComputedStyle(each).filter));
    expect((await blurred()).length).toBeGreaterThan(0);
    expect((await blurred()).every((filter) => filter === 'none')).toBe(true);
    await page.getByRole('button', { name: 'Masquer les montants' }).click();
    await expect.poll(async () => (await blurred()).every((filter) => filter.startsWith('blur('))).toBe(true);
    await page.reload();
    await page.getByRole('button', { name: 'Achat', exact: true }).waitFor();
    await expect.poll(async () => { const all = await blurred(); return all.length > 0 && all.every((filter) => filter.startsWith('blur(')); }).toBe(true);
    expect(await page.getByRole('button', { name: /^Valeur :/ }).evaluate((node) => getComputedStyle(node).filter)).toBe('none');
    await page.getByRole('button', { name: 'Afficher les montants' }).click();
    await expect.poll(async () => (await blurred()).every((filter) => filter === 'none')).toBe(true);
  });

  it('opens the volume profile settings from one of its bars, and draws its POC again once ticked', async () => {
    await open([PROFILE]);
    const [prices] = await panes();
    const column = prices!.left + prices!.width - 4;
    const bar = (await rowOf(prices!, 'series-4', column)) ?? (await rowOf(prices!, 'series-2', column));
    expect(bar).not.toBeNull();
    await page.mouse.dblclick(column, bar! + 2);
    expect(await dialogTitle()).toContain('Volume profile');
    const poc = page.getByRole('checkbox', { name: 'POC' });
    // The POC's row is the only one drawn in its own colour, solid.
    const pocDrawn = () => pixels(prices!, 'series-1');
    expect(await pocDrawn()).toBeGreaterThan(0);
    await poc.uncheck();
    await page.waitForTimeout(300);
    expect(await pocDrawn()).toBe(0);
    await poc.check();
    await page.waitForTimeout(300);
    expect(await pocDrawn()).toBeGreaterThan(0);
  });

  it("shows an exchange's hours of today at once when its clock is pointed at", async () => {
    // The clocks show from 1600 px: below, the account has the top bar.
    await page.setViewportSize(WIDE_VIEWPORT);
    await open();
    const card = page.getByRole('tooltip').filter({ hasText: 'Bourse de Hong Kong' });
    expect(await card.isVisible()).toBe(false);
    await page.getByRole('timer', { name: 'Heure Hong Kong' }).hover();
    await card.waitFor({ state: 'visible' });
    expect(await card.textContent()).toMatch(/matin.*après-midi/);
    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT, clip: { x: 0, y: 0, width: 1400, height: 260 } });
  });

  it('switches to the logarithmic scale from the bar and keeps it', async () => {
    await open();
    const log = page.getByRole('button', { name: 'Échelle logarithmique', exact: true });
    // The engine's copy wins on reload: the change is sent to it a moment after the click, so the reload waits for it.
    const sent = page.waitForResponse((r) => r.url().endsWith(`${API.prefs}/chart`) && r.request().method() === 'PUT');
    await log.click();
    await expect.poll(() => stored<string>('priceScale')).toBe('logarithm');
    await sent;
    await page.reload();
    await expect.poll(() => page.getByRole('button', { name: 'Échelle logarithmique', exact: true }).getAttribute('aria-pressed')).toBe('true');
  });

  it('switches to the light theme from the settings, repaints the chart and keeps the theme', async () => {
    await open();
    await page.getByRole('button', { name: 'Réglages' }).click();
    await page.getByRole('radiogroup', { name: 'Thème' }).getByRole('radio', { name: 'Clair' }).click();
    expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe('light');
    await page.getByRole('radio', { name: 'Graphique' }).click();
    await page.waitForTimeout(SETTLE_MS);
    const [prices] = await panes();
    // The light theme's white up candles, on a chart made again with its colours.
    expect(await pixels(prices!, 'candle-up')).toBeGreaterThan(0);
    await page.reload();
    expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe('light');
  });

  it('saves, favours and applies an indicator template', async () => {
    await open([MA, RSI]);
    const menu = () => page.getByRole('button', { name: "Modèles d'indicateurs" }).click();
    await menu();
    await page.getByRole('button', { name: 'Enregistrer les indicateurs actuels…' }).click();
    await page.getByRole('dialog').getByRole('textbox').fill('Swing');
    await page.getByRole('dialog').getByRole('button', { name: 'Enregistrer' }).click();
    await menu();
    await page.getByText('MM, RSI').waitFor();
    await page.getByRole('button', { name: 'Mettre en favori : Swing' }).click();
    expect(await stored<{ name: string; favorite: boolean }[]>('templates')).toMatchObject([{ name: 'Swing', favorite: true }]);

    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: /^Indicateurs/ }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Retirer' }).first().click();
    await page.keyboard.press('Escape');
    expect(await stored<Setting[]>('indicators')).toHaveLength(1);
    await menu();
    await page.getByRole('button', { name: /^Swing/ }).click();
    expect((await stored<Setting[]>('indicators')).map((s) => s.name)).toEqual(['MA', 'RSI']);
  });

  it('adds a section to a watchlist, moves, renames and removes it', async () => {
    // The engine under test starts without lists: one is made through the API, as the desk makes its first one.
    const api = async (path: string, body: unknown) =>
      (await fetch(`${url}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json() as Promise<{
        watchlists: { id: string }[];
      }>;
    const list = (await api('/api/watchlists', { name: 'Liste principale' })).watchlists[0]!.id;
    await api(`/api/watchlists/${list}/items`, { symbol: 'NVDA', currency: 'USD', exchange: 'NASDAQ' });
    await api(`/api/watchlists/${list}/items`, { symbol: 'AAPL', currency: 'USD', exchange: 'NASDAQ' });
    await open();
    await page.getByRole('radio', { name: 'Watchlists' }).click();
    // The main list opens on the open positions, which only their close takes away.
    const positions = page.getByRole('list', { name: 'Positions en cours' });
    await positions.waitFor();
    expect(await positions.getByRole('button', { name: /^Retirer/ }).count()).toBe(0);
    const rows = page.locator('ul[aria-label^="Valeurs de"] > li');
    const titles = async () => (await rows.allInnerTexts()).map((text) => text.split('\n')[0]);
    const symbols = await titles();
    await page.getByRole('button', { name: 'Changer de watchlist' }).click();
    await page.getByRole('menuitem', { name: 'Ajouter une section' }).click();
    await page.getByRole('dialog').getByRole('textbox').fill('Europe');
    await page.getByRole('dialog').getByRole('button', { name: 'Ajouter' }).click();
    await expect.poll(titles).toEqual([...symbols, 'Europe']);

    await rows.last().dragTo(rows.first());
    await expect.poll(titles).toEqual(['Europe', ...symbols]);
    const section = page.locator('ul[aria-label^="Valeurs de"]').getByRole('button', { name: 'Europe', exact: true });
    await section.dblclick();
    await page.getByRole('dialog').getByRole('textbox').fill('Zone euro');
    await page.getByRole('dialog').getByRole('button', { name: 'Renommer' }).click();
    await expect.poll(titles).toEqual(['Zone euro', ...symbols]);
    await rows.first().hover();
    await page.getByRole('button', { name: 'Retirer la section Zone euro' }).click();
    await expect.poll(titles).toEqual(symbols);
  });

  it('runs a scan from the watchlist menu, opens a stock it found on the chart and adds it to the list in one click', async () => {
    const created = await fetch(`${url}/api/watchlists`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Liste principale' }) });
    expect(created.status).toBe(201);
    await open();
    await page.getByRole('radio', { name: 'Watchlists' }).click();
    await page.getByRole('button', { name: 'Changer de watchlist' }).click();
    await page.getByRole('menuitemradio', { name: /^Scanner/ }).click();
    // The day's largest rises in the US by default: Alpaca's movers, TSLA up 5 % among them.
    const results = page.getByRole('list', { name: 'Résultats du scan' });
    await results.getByTitle('Ouvrir le graphique de TSLA').waitFor();
    await page.getByRole('combobox', { name: 'Marché' }).selectOption({ label: 'Xetra' });
    await page.getByText('Aucune valeur pour ce scan.').waitFor();
    await page.getByRole('combobox', { name: 'Marché' }).selectOption({ label: 'États-Unis' });
    // Followed without joining the list, for its chart.
    await page.getByTitle('Ouvrir le graphique de TSLA').click();
    await page.getByRole('button', { name: /^Valeur : TSLA/ }).waitFor();
    await page.getByRole('button', { name: 'Ajouter TSLA à Liste principale' }).click();
    await page.getByTitle('Dans Liste principale').waitFor();
    await page.getByRole('button', { name: 'Changer de watchlist' }).click();
    await page.getByRole('menuitemradio', { name: /^Liste principale/ }).click();
    await page.getByRole('list', { name: 'Valeurs de Liste principale' }).getByText('TSLA', { exact: true }).waitFor();
  });

  it('resizes the right column by its edge, keeps the width and brings it back with a double click', async () => {
    await open();
    const aside = page.getByRole('complementary', { name: 'Colonne de droite' });
    const width = async () => Math.round((await aside.boundingBox())!.width);
    expect(await width()).toBe(360);
    const edge = (await page.getByRole('separator', { name: 'Largeur de la colonne de droite' }).boundingBox())!;
    await page.mouse.move(edge.x + 4, edge.y + 300);
    await page.mouse.down();
    await page.mouse.move(edge.x - 140, edge.y + 300, { steps: 8 });
    await page.mouse.up();
    expect(await width()).toBeGreaterThan(480);
    await page.reload();
    expect(await width()).toBeGreaterThan(480);
    await page.getByRole('separator', { name: 'Largeur de la colonne de droite' }).dblclick();
    expect(await width()).toBe(360);
  });

  it('sums up the closed trades of one stock in the performance page', async () => {
    const closedAt = Date.now() - 3_600_000;
    createExecutionStore(db).record([
      { execId: 'perf-1', permId: 41, orderRef: null, symbol: 'META', currency: 'USD', side: 'BUY', qty: 2, price: 700, executedAt: closedAt - 3_600_000, fxToBase: 1, commission: 1 },
      { execId: 'perf-2', permId: 42, orderRef: null, symbol: 'META', currency: 'USD', side: 'SELL', qty: 2, price: 720, executedAt: closedAt, fxToBase: 1, commission: 1 },
    ]);
    await open();
    await page.getByRole('radio', { name: 'Performance' }).click();
    await page.getByRole('heading', { name: 'Performance' }).waitFor();
    // The account as the broker counts it now, above the period's figures: the Simulation's cash, and as much before
    // liquidation, a cash account having no margin.
    const now = page.getByRole('region', { name: /^Ton compte aujourd/ });
    await now.getByText('50 000 $US').first().waitFor();
    expect(await now.getByText('50 000 $US').count()).toBeGreaterThanOrEqual(2);
    await page.getByRole('combobox', { name: 'Valeur' }).selectOption('META');
    // 700 to 720 on 2 shares, less 2 $ of commissions.
    await page.getByText('+38 $US', { exact: true }).first().waitFor();
    await page.getByText('1 gagnant, 0 perdant').waitFor();
    expect(await page.getByRole('img', { name: /^Résultat cumulé : \+38 \$US après 1 trade$/ }).count()).toBe(1);
  });

  it("keeps Hermes' notes in the journal, the unread ones counted on its button and marked, a note on a stock opening its chart", async () => {
    db.prepare('INSERT INTO coaching_note (kind, body, written_at, symbol) VALUES (?, ?, ?, ?)').run('conversation', 'META, 1D : on attend la clôture au-dessus de 720.', Date.now(), 'META');
    await open();
    await page.getByRole('radio', { name: 'Journal, 1 note non lue' }).click();
    await page.getByRole('heading', { name: 'Journal de Hermes' }).waitFor();
    await page.getByRole('listitem').filter({ hasText: 'META, 1D : on attend la clôture au-dessus de 720.' }).getByText('Nouveau').waitFor();
    // Read as the journal opens: the count leaves the button.
    await page.getByRole('radio', { name: 'Journal', exact: true }).waitFor();
    await page.getByRole('button', { name: 'META', exact: true }).click();
    expect(await page.getByRole('radio', { name: 'Graphique' }).getAttribute('aria-checked')).toBe('true');
  });

  it('starts the month of observation from the limits, then stops it', async () => {
    await open();
    await page.getByRole('radio', { name: 'Règles' }).click();
    await page.getByRole('button', { name: 'Démarrer' }).click();
    await page.getByRole('heading', { name: /^Mois d'observation, jour 1 sur 30$/ }).waitFor();
    await page.getByRole('button', { name: "Arrêter l'observation" }).click();
    await page.getByRole('heading', { name: "Mois d'observation", exact: true }).waitFor();
    db.prepare("DELETE FROM desk_setting WHERE key = 'observation'").run();
  });

  it('reads the account history in the performance page: real return, drawdown and its curve', async () => {
    const day = (offset: number) => new Date(Date.now() - offset * 86_400_000).toISOString().slice(0, 10);
    const insert = db.prepare('INSERT OR REPLACE INTO account_day (day, nav, flows) VALUES (?, ?, ?)');
    // 10 % up, then a deposit of 500 on a day the account itself lost 500: 1.1 × 10 500 / 11 000, 5 % in all.
    insert.run(day(3), 10_000, 0);
    insert.run(day(2), 11_000, 0);
    insert.run(day(1), 11_000, 500);
    await open();
    await page.getByRole('radio', { name: 'Performance' }).click();
    const account = page.getByRole('region', { name: 'Compte', exact: true });
    await account.getByText('Rendement réel').waitFor();
    expect(await account.getByText(/^\+5 %$/).count()).toBe(1);
    expect(await account.getByText(/^[-−]4,55 %$/).count()).toBe(1);
    // The year in the fiscal table: 500 made on 10 500 put in; 5 % for the TWR and the IRR, the deposit on the last day.
    const years = page.getByRole('region', { name: 'Année par année' });
    await years.getByText('+4,76 %').waitFor();
    expect(await years.getByText(/^\+5 %$/).count()).toBe(2);
    // With trades in the window the account's curve is one choice of the selector; without, it stands alone.
    const curves = page.getByRole('radiogroup', { name: 'Courbe' });
    if (await curves.count()) await curves.getByRole('radio', { name: 'Compte' }).click();
    expect(await page.getByRole('img', { name: /^Valeur du compte : de 10/ }).count()).toBe(1);
    db.prepare('DELETE FROM account_day').run();
  });

  it('shows a closed trade on its day of the calendar, and lists it once the day is clicked', async () => {
    // A Wednesday of November 2026, reached from the current month with the arrows.
    const closedAt = Date.UTC(2026, 10, 4, 15);
    createExecutionStore(db).record([
      { execId: 'cal-1', permId: 31, orderRef: null, symbol: 'MSFT', currency: 'USD', side: 'BUY', qty: 5, price: 60, executedAt: closedAt - 3_600_000, fxToBase: 1, commission: 1 },
      { execId: 'cal-2', permId: 32, orderRef: null, symbol: 'MSFT', currency: 'USD', side: 'SELL', qty: 5, price: 64, executedAt: closedAt, fxToBase: 1, commission: 1 },
    ]);
    await open();
    await page.getByRole('radio', { name: 'Performance' }).click();
    await page.getByRole('heading', { name: 'Calendrier' }).scrollIntoViewIfNeeded();
    const now = new Date();
    for (let months = (now.getFullYear() - 2026) * 12 + now.getMonth() - 10; months > 0; months--) {
      await page.getByRole('button', { name: 'Mois précédent' }).click();
    }
    await page.getByRole('heading', { name: 'novembre 2026' }).waitFor();
    // 60 to 64 on 5 shares, less 2 $ of commissions. Within the calendar's block: the period's list names MSFT too.
    const calendar = page.getByRole('region', { name: 'Calendrier' });
    const day = calendar.getByLabel('Calendrier du mois').getByRole('button', { name: /^4 \+18 \$US/ });
    await day.click();
    await calendar.getByRole('heading', { name: 'mercredi 4 novembre' }).waitFor();
    expect(await calendar.getByRole('listitem').filter({ hasText: 'MSFT' }).filter({ hasText: '+18 $US' }).count()).toBe(1);
  });

  it('adopts a rule Hermes proposed, recalls it in the ticket, and retires it', async () => {
    createRulesStore(db).propose('Pas de nouvelle entrée après deux pertes dans la journée', 'MSFT et NVDA, perdus le même jour.', Date.now());
    await open();
    await page.getByRole('radio', { name: 'Règles' }).click();
    await page.getByText('MSFT et NVDA, perdus le même jour.').waitFor();
    await page.getByRole('button', { name: 'Adopter' }).click();
    await page.getByText('Proposée par Hermes. Aucun trade jugé').waitFor();

    await page.getByRole('radio', { name: 'Graphique' }).click();
    await trade();
    await page.getByText('Tes règles').waitFor();
    await page.getByText('Pas de nouvelle entrée après deux pertes dans la journée').waitFor();

    await page.getByRole('radio', { name: 'Règles' }).click();
    // The rule's own button: each setup and mistake below has one named after it.
    await page.getByRole('button', { name: 'Retirer', exact: true }).click();
    await page.getByText('Aucune pour l’instant.', { exact: true }).waitFor();
  });

  it('shows the selected option of a selector on a page as well as on a panel', async () => {
    await open();
    await page.getByRole('button', { name: 'Réglages' }).click();
    const themes = page.getByRole('radiogroup', { name: 'Thème' });
    const ground = (name: string) => themes.getByRole('radio', { name }).evaluate((button) => getComputedStyle(button).backgroundColor);
    expect(await ground('Sombre')).not.toBe(await ground('Clair'));
  });

  it('opens the desk in three tabs of one browser: each holds one live connection, none waits for one', async () => {
    // One browser profile: its tabs share the six connections it keeps to a host.
    const context = await browser.newContext({ viewport: VIEWPORT, ...TRADER_BROWSER });
    await mantraRead(context);
    const tabs = [await context.newPage(), await context.newPage(), await context.newPage()];
    for (const tab of tabs) {
      await tab.goto(url);
      await tab.getByRole('button', { name: 'Achat', exact: true }).waitFor({ timeout: 10_000 });
    }
    // Each tab still live: the account comes on every one.
    for (const tab of tabs) await tab.getByText('Capital').first().waitFor();
    await context.close();
  });

  it('stands whole on a phone: views under the thumb, nothing past the screen, every control wide enough for a finger', async () => {
    const post = (path: string, body: unknown) => fetch(`${url}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const { watchlists } = (await (await post('/api/watchlists', { name: 'Liste principale' })).json()) as { watchlists: { id: string }[] };
    await post(`/api/watchlists/${watchlists[0]!.id}/items`, { symbol: 'MSFT', currency: 'USD', exchange: 'NASDAQ' });
    const context = await browser.newContext({ ...devices['iPhone 14'], ...TRADER_BROWSER });
    await mantraRead(context);
    const phone = await context.newPage();
    phone.setDefaultTimeout(STEP_TIMEOUT_MS);
    await phone.goto(url);
    const tab = (name: string | RegExp) => phone.getByRole('radiogroup', { name: 'Vue', exact: true }).getByRole('radio', { name });
    // The controls on screen lower than a fingertip, and the fields whose text iOS would zoom into; a box in a label is
    // as tall as its label.
    const tooSmall = () =>
      phone.evaluate((finger) => {
        const seen = [...document.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea')].filter((each) => each.checkVisibility({ visibilityProperty: true }));
        const low = seen.map((each) => (each.matches('label input') ? each.closest('label')! : each)).filter((each) => each.getBoundingClientRect().height < finger - 0.5);
        const zoomed = seen.filter((each) => each.matches('input:not([type=checkbox], [type=radio]), select, textarea') && parseFloat(getComputedStyle(each).fontSize) < 16);
        return [...low, ...zoomed].map((each) => each.getAttribute('aria-label') ?? each.textContent);
      }, FINGER_PX);
    // The words on screen under 12 px: none reads at arm's length.
    const tooFine = () =>
      phone.evaluate(() => {
        const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        const fine: string[] = [];
        while (texts.nextNode()) {
          const holder = texts.currentNode.parentElement!;
          // A logo's two letters stand for a picture.
          if (texts.currentNode.textContent!.trim() && !holder.closest('script, style, option, [aria-hidden]') && holder.checkVisibility({ visibilityProperty: true }) && parseFloat(getComputedStyle(holder).fontSize) < 12) fine.push(texts.currentNode.textContent!);
        }
        return fine;
      });
    // The page itself never scrolls, down or sideways; nor does a view sideways.
    const past = () =>
      phone.evaluate(() => {
        const boxes = [document.documentElement, ...document.querySelectorAll<HTMLElement>('section > .overflow-auto')].filter((each) => each.checkVisibility());
        return { down: document.documentElement.scrollHeight - innerHeight, sideways: Math.max(...boxes.map((each) => each.scrollWidth - each.clientWidth)) };
      });

    // « Maintenant » first, its figures the account's; the chart one tab away.
    const now = phone.getByRole('region', { name: 'Maintenant' });
    await now.getByText(/^Encore .* avant ta limite de perte du jour/).waitFor();
    expect(await tab('Maintenant').getAttribute('aria-checked')).toBe('true');
    expect(await past()).toEqual({ down: 0, sideways: 0 });
    expect(await tooSmall()).toEqual([]);
    await tab('Graphique').tap();
    await now.waitFor({ state: 'hidden' });
    await phone.getByRole('button', { name: 'Achat', exact: true }).waitFor();
    expect(await past()).toEqual({ down: 0, sideways: 0 });
    expect(await tooSmall()).toEqual([]);
    // The units keep the row under the chart, the one on screen among them; the other tools are named in full in a menu:
    // nothing to slide for.
    const units = phone.getByRole('radiogroup', { name: 'Unité de temps' });
    expect(await units.getByRole('radio').count()).toBe(5);
    const pinned = (await units.getByRole('radio').last().boundingBox())!;
    expect(pinned.x + pinned.width).toBeLessThanOrEqual((await phone.getByRole('button', { name: 'Toutes les unités de temps' }).boundingBox())!.x + 0.5);
    await phone.getByRole('button', { name: 'Outils du graphique' }).tap();
    for (const name of [/^Indicateurs/, "Modèles d'indicateurs", 'Mises en page', 'Capture du graphique', 'Réinitialiser la vue']) await phone.getByRole('button', { name, exact: true }).waitFor();
    await phone.getByRole('radiogroup', { name: 'Séance' }).waitFor();
    expect(await tooSmall()).toEqual([]);
    // Menus and windows are sheets at the foot of the screen, the width of it; one pulled down by its grip closes.
    const screen = devices['iPhone 14'].viewport;
    const atFoot = async (sheet: Locator) => {
      await phone.waitForTimeout(SETTLE_MS);
      const box = (await sheet.boundingBox())!;
      return { x: box.x, width: box.width, foot: Math.round(box.y + box.height) };
    };
    const tools = phone.locator('#chart-tools');
    expect(await atFoot(tools)).toEqual({ x: 0, width: screen.width, foot: screen.height });
    const pull = async (sheet: Locator, by: number) => {
      const grip = (await sheet.locator('> .sheet-grip').boundingBox())!;
      const fingers = await context.newCDPSession(phone);
      const [x, y] = [grip.x + grip.width / 2, grip.y + grip.height / 2];
      await fingers.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      for (let step = 1; step <= 5; step++) await fingers.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + (by * step) / 5 }] });
      await fingers.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };
    await pull(tools, 30);
    expect(await atFoot(tools)).toEqual({ x: 0, width: screen.width, foot: screen.height });
    await pull(tools, 160);
    await tools.waitFor({ state: 'hidden' });
    await phone.getByRole('button', { name: 'Outils du graphique' }).tap();
    // One picked closes the menu; the catalogue holds in the screen.
    await phone.getByRole('button', { name: /^Indicateurs/ }).tap();
    const catalogue = phone.getByRole('dialog', { name: 'Indicateurs' });
    expect(await atFoot(catalogue)).toEqual({ x: 0, width: screen.width, foot: screen.height });
    expect(await catalogue.getByRole('searchbox').evaluate((field) => field === document.activeElement)).toBe(false);
    await catalogue.getByRole('combobox', { name: "Familles d'indicateurs" }).selectOption('Momentum');
    await catalogue.getByRole('button', { name: 'Ajouter' }).first().waitFor();
    expect(await phone.getByRole('button', { name: 'Capture du graphique' }).count()).toBe(0);
    expect(await catalogue.getByRole('list').evaluate((list) => list.scrollWidth - list.clientWidth)).toBe(0);
    expect(await tooSmall()).toEqual([]);
    await catalogue.getByRole('button', { name: 'Fermer' }).tap();
    const foot = await phone.getByRole('navigation', { name: 'Vues' }).boundingBox();
    expect(foot!.y + foot!.height).toBe(devices['iPhone 14'].viewport.height);
    await phone.getByRole('button', { name: 'Achat', exact: true }).tap();
    await phone.getByRole('dialog', { name: /^Ordre/ }).waitFor();
    // Its title gives the last price: pulled open, the window covers the chart's axis.
    await phone.getByRole('dialog', { name: /^Ordre/ }).getByLabel('Dernier prix').first().waitFor();
    expect(await tooSmall()).toEqual([]);
    expect(await tooFine()).toEqual([]);

    await phone.getByRole('button', { name: "Fermer l'ordre" }).tap();
    await phone.getByRole('dialog', { name: /^Ordre/ }).waitFor({ state: 'hidden' });

    // The lists take the chart's place; a stock picked brings its chart back.
    await tab('Valeurs').tap();
    expect(await tooSmall()).toEqual([]);
    expect(await tooFine()).toEqual([]);
    // The positions scroll with the list under them, which they would push off a short screen.
    const positions = phone.getByRole('list', { name: 'Positions en cours' });
    const top = async () => (await positions.boundingBox())!.y;
    await phone.setViewportSize({ width: 390, height: 450 });
    const before = await top();
    await positions.hover();
    await phone.mouse.wheel(0, 200);
    await expect.poll(top).toBeLessThan(before);
    await phone.setViewportSize(devices['iPhone 14'].viewport);
    await phone.getByRole('complementary').getByRole('button', { name: /MSFT/ }).first().tap();
    await phone.getByRole('button', { name: /^Valeur : MSFT/ }).waitFor();
    expect(await tab('Graphique').getAttribute('aria-checked')).toBe('true');

    // Hermes on a page of his own, about the stock on screen, his keyboard left down; another tab brings the chart back.
    await tab('Hermes').tap();
    const hermes = phone.getByRole('region', { name: 'Hermes' });
    await hermes.getByText('Pas encore d’analyse de MSFT.', { exact: false }).waitFor();
    await hermes.getByRole('button', { name: 'Parler à Hermes' }).waitFor();
    expect(await hermes.getByLabel('Question à Hermes').evaluate((field) => field === document.activeElement)).toBe(false);
    expect(await tab('Hermes').getAttribute('aria-checked')).toBe('true');
    // The top bar stays over his screen, without the chart's stock.
    await phone.getByRole('button', { name: 'Règles et réglages' }).waitFor();
    await phone.getByRole('button', { name: 'Changer de compte' }).waitFor();
    expect(await past(), 'Hermes').toEqual({ down: 0, sideways: 0 });
    expect(await tooSmall()).toEqual([]);
    await hermes.getByLabel('Question à Hermes').fill('Et ce stop ?');
    await tab('Graphique').tap();
    await hermes.waitFor({ state: 'hidden' });
    await phone.getByRole('button', { name: 'Achat', exact: true }).waitFor();
    await tab('Hermes').tap();
    expect(await hermes.getByLabel('Question à Hermes').inputValue()).toBe('Et ce stop ?');

    // The « Carnet »: the trades, the performance and the notes under one tab, every section of them in sight.
    await tab(/^Carnet/).tap();
    const book = phone.getByRole('radiogroup', { name: 'Carnet' });
    const slides = () => phone.evaluate(() => [...document.querySelectorAll<HTMLElement>('[role=radiogroup]')].filter((each) => each.checkVisibility() && each.scrollWidth > each.clientWidth + 1).map((each) => each.getAttribute('aria-label')));
    for (const [name, view] of [['Trades', 'Trades'], ['Performance', 'Performance'], [/^Notes/, 'Journal']] as const) {
      await book.getByRole('radio', { name }).tap();
      await phone.getByRole('region', { name: view, exact: true }).waitFor();
      await phone.waitForTimeout(SETTLE_MS);
      expect(await tab(/^Carnet/).getAttribute('aria-checked')).toBe('true');
      expect(await past(), view).toEqual({ down: 0, sideways: 0 });
      expect(await slides(), view).toEqual([]);
      expect(await tooSmall(), view).toEqual([]);
    }
    for (const name of ['Règles', 'Réglages']) {
      await phone.getByRole('button', { name: 'Règles et réglages' }).tap();
      await phone.getByRole('button', { name, exact: true }).tap();
      await phone.getByRole('heading', { name, level: 1 }).waitFor();
      expect(await past(), name).toEqual({ down: 0, sideways: 0 });
    }

    // Installed on the home screen: its manifest and every icon served.
    const manifest = await context.request.get(`${url}${await phone.locator('link[rel=manifest]').getAttribute('href')}`);
    expect(manifest.headers()['content-type']).toContain('application/manifest+json');
    const { display, icons } = (await manifest.json()) as { display: string; icons: { src: string }[] };
    expect(display).toBe('standalone');
    for (const src of [...icons.map((each) => each.src), '/icon-180.png']) expect((await context.request.get(`${url}${src}`)).headers()['content-type'], src).toBe('image/png');
    await context.close();
  });

  it('works an indicator with a thumb: one button beside its name, the height of a finger, its window does the rest', async () => {
    const context = await browser.newContext({ ...devices['iPhone 14'], viewport: { width: 360, height: 640 }, ...TRADER_BROWSER });
    await mantraRead(context);
    await context.addInitScript(
      ([key, prefs]) => localStorage.getItem(key) ?? localStorage.setItem(key, prefs),
      [CHART_PREFS, JSON.stringify({ version: CHART_PREFS_VERSION, period: '15m', indicators: [PROFILE, RSI, MACD] })] as const,
    );
    const phone = await context.newPage();
    phone.setDefaultTimeout(STEP_TIMEOUT_MS);
    await phone.goto(url);
    await phone.getByRole('radiogroup', { name: 'Vue', exact: true }).getByRole('radio', { name: 'Graphique' }).tap();
    await phone.getByRole('button', { name: 'Achat', exact: true }).waitFor();
    await phone.waitForTimeout(SETTLE_MS);
    const kept = () => phone.evaluate((key) => (JSON.parse(localStorage.getItem(key)!).indicators as Setting[]).map(({ name, visible, collapsed }) => `${name}${visible ? '' : ' hidden'}${collapsed ? ' folded' : ''}`), CHART_PREFS);
    const panel = phone.getByRole('dialog', { name: "Réglages de l'indicateur" });
    // The panes' tops, from the prices down: a canvas to each, over the chart's width.
    const tops = () => phone.evaluate(() => [...new Set([...document.querySelectorAll('main canvas')].map((each) => each.getBoundingClientRect()).filter((box) => box.left === 0 && box.height > 30).map((box) => box.top))].toSorted((a, b) => a - b));
    const [prices, first] = await tops();
    // The legend is drawn on the canvas: its button is felt for along the row, then closed over each time.
    const openAt = async (y: number) => {
      for (let x = 40; x < 280; x += 20) {
        await phone.touchscreen.tap(x, y);
        if (await panel.waitFor({ timeout: 250 }).then(() => true, () => false)) return x;
        // A miss reads the candle there, its prices over the legend: a touch elsewhere lets it go.
        await phone.touchscreen.tap(20, prices! + 110);
      }
      throw new Error(`no button on the row at ${y}`);
    };
    // The whole height of a finger answers, not the glyph alone.
    const x = await openAt(first! + 18);
    await panel.getByRole('heading', { name: 'RSI, indice de force relative' }).waitFor();
    await panel.getByRole('button', { name: 'Annuler' }).tap();
    await phone.touchscreen.tap(x, first! + 36);
    await panel.getByRole('heading', { name: 'RSI, indice de force relative' }).waitFor();
    const actions = panel.getByRole('group', { name: 'Sur le graphique' });
    const boxes = await actions.getByRole('button').evaluateAll((all) => all.map((each) => { const { left, right, height } = each.getBoundingClientRect(); return { left, right, height, cut: each.scrollWidth > each.clientWidth }; }));
    expect(boxes).toHaveLength(5);
    for (const box of boxes) expect(box.left >= 0 && box.right <= 360 && box.height >= FINGER_PX && !box.cut, JSON.stringify(box)).toBe(true);
    await actions.getByRole('button', { name: 'Descendre' }).tap();
    await expect.poll(kept).toEqual(['VRVP', 'MACD', 'RSI']);
    await actions.getByRole('button', { name: 'Masquer' }).tap();
    await actions.getByRole('button', { name: 'Afficher' }).waitFor();
    await expect.poll(kept).toEqual(['VRVP', 'MACD', 'RSI hidden']);
    await actions.getByRole('button', { name: 'Retirer' }).tap();
    await panel.waitFor({ state: 'hidden' });
    await expect.poll(kept).toEqual(['VRVP', 'MACD']);
    // One drawn on the prices has no pane to fold or move.
    await openAt(prices! + 18);
    expect(await actions.getByRole('button').allInnerTexts()).toEqual(['Masquer', 'Retirer']);
    await context.close();
  });

  it('keeps half of a phone for the candles over three indicators, and gives the whole screen to the one tapped twice', async () => {
    const context = await browser.newContext({ ...devices['iPhone 14'], viewport: { width: 390, height: 797 }, ...TRADER_BROWSER });
    await mantraRead(context);
    await context.addInitScript(
      ([key, prefs]) => localStorage.getItem(key) ?? localStorage.setItem(key, prefs),
      [CHART_PREFS, JSON.stringify({ version: CHART_PREFS_VERSION, period: '15m', indicators: [RSI, MACD, setting('EWO', [5, 35, 100, 60], ['series-1', 'series-2'])] })] as const,
    );
    const phone = await context.newPage();
    phone.setDefaultTimeout(STEP_TIMEOUT_MS);
    await phone.goto(url);
    await phone.getByRole('radiogroup', { name: 'Vue', exact: true }).getByRole('radio', { name: 'Graphique' }).tap();
    await phone.getByRole('button', { name: 'Achat', exact: true }).waitFor();
    await phone.waitForTimeout(SETTLE_MS);
    // The panes shown, from the top, the time axis last.
    const shown = () =>
      phone.evaluate(() => {
        const boxes = [...document.querySelectorAll('main canvas')].map((each) => each.getBoundingClientRect()).filter((box) => box.left === 0 && box.height > 0);
        return [...new Map(boxes.map((box) => [box.top, box.height]))].toSorted((one, other) => one[0] - other[0]).map(([top, height]) => ({ top, height }));
      });
    const twice = async (x: number, y: number) => {
      await phone.touchscreen.tap(x, y);
      await phone.touchscreen.tap(x, y);
    };
    const fullScreen = (pressed: boolean) => phone.getByRole('button', { name: 'Plein écran', pressed }).waitFor();
    const atRest = await shown();
    expect(atRest).toHaveLength(5);
    expect(atRest[0]!.height).toBeGreaterThanOrEqual(797 / 2);
    for (const pane of atRest.slice(1, 4)) expect(pane.height).toBeGreaterThanOrEqual(FINGER_PX);
    // An indicator, alone with the time axis under it; then the rest back as it was.
    await twice(200, atRest[2]!.top + atRest[2]!.height / 2);
    await fullScreen(true);
    await expect.poll(async () => (await shown()).length).toBe(2);
    expect((await shown())[0]!.height).toBeGreaterThan(650);
    await twice(200, 300);
    await fullScreen(false);
    await expect.poll(shown).toEqual(atRest);
    // The candles, tapped where the candle read then offers its alert: the second tap poses none.
    await twice(300, atRest[0]!.top + 22);
    await fullScreen(true);
    await expect.poll(async () => (await shown()).length).toBe(2);
    expect(await phone.getByRole('status', { name: 'Bougie choisie' }).count()).toBe(0);
    await twice(200, 300);
    await fullScreen(false);
    await expect.poll(shown).toEqual(atRest);
    expect(((await (await fetch(`${url}/api/price-alerts`)).json()) as unknown[]).length).toBe(0);
    // Two taps apart in time read a candle, then let it go: nothing opens.
    await phone.touchscreen.tap(200, 300);
    await phone.waitForTimeout(450);
    await phone.touchscreen.tap(200, 300);
    await phone.waitForTimeout(SETTLE_MS);
    await fullScreen(false);
    // A line drawn on the desk opens its settings, and the chart stays in its place.
    // The first touch lets the last reading go, the second reads the price there.
    await phone.touchscreen.tap(200, 200);
    await phone.waitForTimeout(600);
    await phone.touchscreen.tap(200, 200);
    const read = await phone.getByRole('button', { name: /^Alerte à/ }).innerText();
    const line = { id: crypto.randomUUID(), symbol: 'AAPL', tool: 'horizontalStraightLine', points: [{ timestamp: Date.now(), value: Number(read.replace(/[^\d,]/g, '').replace(',', '.')) }], text: null };
    await fetch(`${url}/api/drawings/${line.id}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(line) });
    await phone.reload();
    await phone.getByRole('radiogroup', { name: 'Vue', exact: true }).getByRole('radio', { name: 'Graphique' }).tap();
    await phone.waitForTimeout(SETTLE_MS);
    await twice(200, 200);
    await phone.getByRole('dialog', { name: 'Ligne', exact: true }).waitFor();
    await fullScreen(false);
    await fetch(`${url}/api/drawings/${line.id}`, { method: 'DELETE' });
    await context.close();
  });

  it('works the chart and an order with a thumb: a candle read, an alert at the height lifted from, the ticket under the chart its stop moves on, sent by a slide', async () => {
    const context = await browser.newContext({ ...devices['iPhone 14'], ...TRADER_BROWSER });
    await mantraRead(context);
    const phone = await context.newPage();
    phone.setDefaultTimeout(STEP_TIMEOUT_MS);
    const fingers = await context.newCDPSession(phone);
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', x = 0, y = 0) => fingers.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
    const drag = async (from: { x: number; y: number }, right: number) => {
      await touch('touchStart', from.x, from.y);
      for (let step = 1; step <= 6; step++) await touch('touchMove', from.x + (right * step) / 6, from.y);
      await touch('touchEnd');
    };
    await phone.goto(url);
    await phone.getByRole('radiogroup', { name: 'Vue', exact: true }).getByRole('radio', { name: 'Graphique' }).tap();
    const buy = phone.getByRole('button', { name: 'Achat', exact: true });
    await buy.waitFor();
    await phone.waitForTimeout(SETTLE_MS);
    // iOS 26 blurs the top of an installed page unless what it finds there, 4 px down at the middle, is held in place, as
    // wide as the screen and of one solid colour. It keeps the bar it found for as long as it is rendered, under the ticket too.
    const held = () =>
      phone.evaluate(() => {
        let each = document.elementFromPoint(innerWidth / 2, 4);
        while (each && !['fixed', 'sticky'].includes(getComputedStyle(each).position)) each = each.parentElement;
        if (!each) return null;
        const { width, height } = each.getBoundingClientRect();
        const { backgroundColor, backdropFilter } = getComputedStyle(each);
        return { tag: each.tagName, wide: width === innerWidth, tall: height > 10 && height < innerHeight / 2, solid: backgroundColor.startsWith('rgb('), glass: backdropFilter !== 'none' };
      });
    expect(await held()).toEqual({ tag: 'HEADER', wide: true, tall: true, solid: true, glass: false });
    // Nothing floats over the candles: the buttons stand under the canvas.
    const chart = (await phone.locator('main canvas').first().boundingBox())!;
    for (const name of ['Achat', 'Vente', 'Parler à Hermes', 'Plein écran']) expect((await phone.getByRole('button', { name, exact: true }).boundingBox())!.y, String(name)).toBeGreaterThan(chart.y + chart.height);

    // The whole screen for the candles: the desk and the indicators out of the way, the units kept, and all of it back.
    const full = phone.getByRole('button', { name: 'Plein écran' });
    const tabs = phone.getByRole('radiogroup', { name: 'Vue', exact: true });
    const covered = (locator: Locator) => locator.evaluate((each) => { const box = each.getBoundingClientRect(); return !each.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)); });
    await full.tap();
    await expect.poll(() => covered(phone.getByRole('banner'))).toBe(true);
    expect((await phone.locator('main').boundingBox())!).toEqual({ x: 0, y: 0, ...devices['iPhone 14'].viewport });
    expect((await phone.locator('main canvas').first().boundingBox())!.height).toBeGreaterThan(chart.height + 150);
    expect(await phone.getByRole('radiogroup', { name: 'Unité de temps' }).getByRole('radio').count()).toBe(5);
    await full.tap();
    await tabs.waitFor();
    await phone.waitForTimeout(SETTLE_MS);
    expect((await phone.locator('main canvas').first().boundingBox())!).toEqual(chart);

    // A finger laid on the chart reads the candle under it; another touch lets it go.
    const reading = phone.getByRole('status', { name: 'Bougie choisie' });
    await touch('touchStart', chart.x + 120, chart.y + 180);
    await reading.waitFor();
    await touch('touchEnd');
    expect(await reading.innerText()).toMatch(/Ouv\.\s+[\d ,]+\s+Haut\s+[\d ,]+\s+Clôt\.\s+[\d ,]+\s+Bas\s+[\d ,]+/);
    const alert = phone.getByRole('button', { name: /^Alerte à / });
    const price = Number((await alert.innerText()).replace(/[^\d,]/g, '').replace(',', '.'));
    await alert.tap();
    await reading.waitFor({ state: 'hidden' });
    await expect.poll(async () => ((await (await fetch(`${url}/api/price-alerts`)).json()) as { price: number }[]).map((each) => each.price)).toEqual([price]);

    // Bought: the ticket takes the foot of the screen, the chart above it, its stop and its target posed from the last price.
    await buy.tap();
    const ticket = phone.getByRole('dialog', { name: 'Ordre', exact: true });
    await ticket.waitFor();
    await phone.waitForTimeout(SETTLE_MS);
    const [window, candles] = [(await ticket.boundingBox())!, (await phone.locator('main canvas').first().boundingBox())!];
    expect([window.x, window.width, window.y + window.height]).toEqual([0, devices['iPhone 14'].viewport.width, devices['iPhone 14'].viewport.height]);
    expect(candles.height).toBeGreaterThan(150);
    expect(candles.y + candles.height).toBeLessThanOrEqual(window.y);
    expect(await tabs.isVisible()).toBe(false);
    expect(await phone.getByRole('banner').first().evaluate((each) => each.checkVisibility({ visibilityProperty: true }))).toBe(true);
    expect(await ticket.getByLabel('Ordre avec stop et objectif').isChecked()).toBe(true);
    expect(await ticket.getByRole('radiogroup', { name: 'Risque' }).getByRole('radio').nth(1).isChecked()).toBe(true);
    const stop = ticket.getByRole('textbox', { name: 'Stop', exact: true });
    const posed = await stop.inputValue();
    // Its three levels in reach without a scroll, and the stop's line on the chart going down with its price.
    for (const level of ['Entrée', 'Stop', 'Objectif']) expect(await covered(ticket.getByRole('textbox', { name: level, exact: true })), level).toBe(false);
    const drawn = await phone.locator('main').screenshot();
    await ticket.getByRole('button', { name: 'Stop : plus bas' }).tap();
    const lowered = await stop.inputValue();
    expect(Number(lowered.replace(',', '.'))).toBeLessThan(Number(posed.replace(',', '.')));
    await phone.waitForTimeout(SETTLE_MS);
    expect(drawn.equals(await phone.locator('main').screenshot())).toBe(false);

    // The page cut short by Android's keyboard: the send button no longer covers the price being typed.
    const { width, height } = devices['iPhone 14'].viewport;
    await phone.setViewportSize({ width, height: Math.round(height / 2) });
    await stop.scrollIntoViewIfNeeded();
    expect(await covered(stop)).toBe(false);
    await phone.setViewportSize({ width, height });

    // Sized by the half percent from the start, and nothing sent before the whole order was seen. A finger up on the window makes it taller, over the chart
    // up to the bar at the top; what is left scrolls; a finger down gives the chart back.
    const send = ticket.getByRole('button', { name: /^Acheter / });
    const order = ticket.locator('[data-read-through]');
    const tall = async () => (await ticket.boundingBox())!.height;
    const pull = async (down: number) => {
      const box = (await ticket.boundingBox())!;
      const start = { x: 40, y: down < 0 ? box.y + box.height / 2 : box.y + 20 };
      await touch('touchStart', start.x, start.y);
      for (let step = 1; step <= 4; step++) await touch('touchMove', start.x, start.y + (down * step) / 4);
      await touch('touchEnd');
    };
    await expect.poll(tall).toBe(window.height);
    await expect.poll(() => send.innerText()).toMatch(/Fais défiler jusqu’en bas/);
    // The order scrolls in its window, never the desk behind it.
    expect(await phone.evaluate(() => document.scrollingElement!.scrollHeight - innerHeight)).toBe(0);
    expect(await send.isDisabled()).toBe(true);
    await pull(-120);
    await expect.poll(tall).toBeGreaterThan(window.height + 150);
    await phone.waitForTimeout(SETTLE_MS);
    const [bar, opened] = [(await phone.getByRole('banner').first().boundingBox())!, (await ticket.boundingBox())!];
    expect(opened.y).toBeGreaterThanOrEqual(bar.y + bar.height - 1);
    expect(opened.y + opened.height).toBe(window.y + window.height);
    expect(Number(await ticket.getByRole('textbox', { name: 'Quantité' }).inputValue())).toBeGreaterThan(0);
    await order.evaluate((each) => each.scrollTo(0, each.scrollHeight));
    await expect.poll(() => send.isEnabled()).toBe(true);
    await order.evaluate((each) => each.scrollTo(0, 0));
    await pull(120);
    await expect.poll(tall).toBe(window.height);
    expect(await send.isEnabled()).toBe(true);

    // The summary, then the slide: cut short, nothing leaves.
    await phone.waitForTimeout(SETTLE_MS);
    await send.tap();
    const thumb = phone.getByRole('slider', { name: /^Glisse pour envoyer/ });
    await expect.poll(() => thumb.getAttribute('aria-disabled')).toBe('false');
    await phone.waitForTimeout(SETTLE_MS);
    const at = (await thumb.boundingBox())!;
    const from = { x: at.x + at.width / 2, y: at.y + at.height / 2 };
    const room = (await thumb.locator('..').boundingBox())!.width - at.width;
    const sent: string[] = [];
    phone.on('request', (request) => request.method() === 'POST' && request.url().endsWith('/api/orders') && sent.push(request.postData() ?? ''));
    await thumb.tap();
    await drag(from, room * 0.6);
    await phone.waitForTimeout(SETTLE_MS);
    expect(sent).toEqual([]);
    expect(await thumb.isVisible()).toBe(true);
    await drag(from, room);
    await ticket.waitFor({ state: 'hidden' });
    await phone.getByRole('status').filter({ hasText: /^Achat envoyé/ }).waitFor();
    expect(sent).toHaveLength(1);
    expect(JSON.parse(sent[0]!)).toMatchObject({ side: 'LONG', stop: Number(lowered.replace(',', '.')) });
    await context.close();
  });

  it('prepares a stop on a phone with its price, its kind and its shares alone, in view without a scroll over its own candles', async () => {
    const broker = new ScriptedBroker({ now: Date.now });
    const account = broker.account.bind(broker);
    // Not the stock the chart opens on: the window comes up while its candles are still those of the one before.
    const held = account().positions.find((each) => each.symbol === 'AIR')!;
    broker.account = () => ({ ...account(), orders: account().orders.filter((each) => each.symbol !== held.symbol) });
    const desk = await serveDesk(openDatabase(':memory:'), broker, WEB_ROOT);
    const context = await browser.newContext({ ...devices['iPhone 14'], ...TRADER_BROWSER });
    await mantraRead(context);
    // Every price the chart writes, a frame's passing ones too.
    await context.addInitScript(() => {
      const written: string[] = Object.assign(window, { written: [] }).written;
      const write = CanvasRenderingContext2D.prototype.fillText;
      CanvasRenderingContext2D.prototype.fillText = function (...text) {
        written.push(text[0]);
        write.apply(this, text);
      };
    });
    const phone = await context.newPage();
    phone.setDefaultTimeout(STEP_TIMEOUT_MS);
    await phone.goto(desk.url);
    await phone.getByRole('button', { name: 'Préparer un stop' }).tap();
    const ticket = phone.getByRole('dialog', { name: 'Ordre', exact: true });
    await ticket.getByRole('heading', { name: 'Préparer un stop' }).waitFor();
    await phone.waitForTimeout(SETTLE_MS);
    const price = ticket.getByRole('textbox', { name: 'Prix', exact: true });
    const shares = ticket.getByRole('textbox', { name: 'Actions' });
    const kind = ticket.getByRole('radiogroup', { name: "Type d'ordre" });
    const heights = await Promise.all([price, kind, shares].map(async (each) => (await each.boundingBox())!.y));
    expect(heights).toEqual([...heights].sort((a, b) => a - b));
    expect(await ticket.getByRole('radio').allTextContents()).toEqual(['Stop', 'Stop limite']);
    expect(await ticket.getByRole('radio', { name: 'Stop', exact: true }).isChecked()).toBe(true);
    expect(await ticket.getByRole('checkbox').count()).toBe(0);
    expect(await shares.inputValue()).toBe(String(held.qty));
    // Its price is the trader's to give: at the last one it would go off at once. The limit of a stop limit comes in view too.
    await price.fill(String(Math.round(held.marketPrice * 0.9)));
    await ticket.getByRole('radio', { name: 'Stop limite' }).tap();
    await ticket.getByRole('textbox', { name: 'Limite' }).waitFor();
    expect(await ticket.locator('[data-read-through]').evaluate((each) => each.scrollHeight - each.clientHeight)).toBe(0);
    expect(await ticket.getByRole('slider').getAttribute('aria-disabled')).toBe('false');
    // The longest name an order takes: its two lines whole over the hint, a cut one reads 140.30 for 140,30.
    const name = ticket.getByText(/^Vendre .* stop limite à /);
    expect(await name.evaluate((each) => each.scrollHeight - each.clientHeight)).toBe(0);

    // The thumb focused after a field typed in, as an iPhone does under a finger: no ring; Tab, there is a keyboard, brings it.
    const ring = async (key: string) => {
      await price.focus();
      await phone.keyboard.press(key);
      await ticket.getByRole('slider').focus();
      return ticket.getByRole('slider').evaluate((each) => getComputedStyle(each).outlineStyle);
    };
    expect(await ring('End')).toBe('none');
    expect(await ring('Tab')).toBe('solid');

    // Apple under 195, then Airbus under 155: the axis never spread around the one with the candles of the other.
    const axis = await phone.evaluate(() => (window as unknown as { written: string[] }).written.filter((text) => /^\d+,\d\d$/.test(text)).map((text) => Number(text.replace(',', '.'))));
    expect(axis).toContain(held.avgCost);
    expect(Math.max(...axis)).toBeLessThan(200);

    // The chart's tools are under the window: its unit of time is in the bar at the top, whole, the stop typed still on the axis.
    const unit = phone.getByRole('banner').getByRole('button', { name: /^Unité de temps : / });
    expect((await unit.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await unit.tap();
    await phone.evaluate(() => ((window as unknown as { written: string[] }).written.length = 0));
    await phone.getByRole('banner').getByRole('button', { name: '1 jour', exact: true }).tap();
    await phone.getByRole('banner').getByRole('button', { name: 'Unité de temps : 1 jour' }).waitFor();
    await expect.poll(() => phone.evaluate(() => (window as unknown as { written: string[] }).written)).toContain(await price.inputValue());
    await context.close();
    await desk.app.close();
  });

  it('shows a notification sent to a phone, and opens the desk on what it is about when it is touched', async () => {
    // The whole browser: the light one of the other tests has no notifications. Kept off the machine's own bus, or they
    // would go to its desktop.
    const whole = await chromium.launch({ channel: 'chromium', env: { ...process.env, DBUS_SESSION_BUS_ADDRESS: 'disabled:' } });
    const context = await whole.newContext({ ...devices['iPhone 14'], ...TRADER_BROWSER });
    await mantraRead(context);
    await context.grantPermissions(['notifications'], { origin: new URL(url).origin });
    const phone = await context.newPage();
    phone.setDefaultTimeout(STEP_TIMEOUT_MS);
    // The desk closed: the notification's address opens it there, and leaves nothing in the bar.
    await phone.goto(`${url}/?open=${encodeURIComponent(JSON.stringify({ page: 'chart', symbol: 'MSFT' }))}`);
    await phone.getByRole('button', { name: /^Valeur : MSFT/ }).waitFor();
    expect(new URL(phone.url()).search).toBe('');

    // The desk open: the service worker shows what the engine sent, then tells the page.
    const started = context.waitForEvent('serviceworker');
    await phone.evaluate(() => navigator.serviceWorker.register('/sw.js').then(() => navigator.serviceWorker.ready).then(() => undefined));
    const worker = await started;
    const push = await context.newCDPSession(phone);
    const registered = new Promise<string>((done) => push.on('ServiceWorker.workerRegistrationUpdated', ({ registrations }) => registrations[0] && done(registrations[0].registrationId)));
    await push.send('ServiceWorker.enable');
    const registrationId = await registered;
    const touch = async (notice: Notice) => {
      // Read only once displayed: Chromium takes a notification listed before it is on screen for a closed one, and drops it.
      await worker.evaluate(() => {
        const scope = self as unknown as { registration: ServiceWorkerRegistration; displayed: Promise<void> };
        const show = ServiceWorkerRegistration.prototype.showNotification;
        scope.displayed = new Promise((done) => {
          scope.registration.showNotification = (...asked) => show.apply(scope.registration, asked).then(done);
        });
      });
      await push.send('ServiceWorker.deliverPushMessage', { origin: new URL(url).origin, registrationId, data: JSON.stringify(notice) });
      await worker.evaluate(() => (self as unknown as { displayed: Promise<void> }).displayed);
      const shown = () => worker.evaluate(async () => (await (self as unknown as { registration: ServiceWorkerRegistration }).registration.getNotifications()).map(({ title, body }) => ({ title, body })));
      await expect.poll(shown, { timeout: STEP_TIMEOUT_MS }).toEqual([{ title: notice.title, body: notice.body }]);
      await worker.evaluate(async () => {
        const scope = self as unknown as { registration: ServiceWorkerRegistration; NotificationEvent: new (type: string, init: { notification: Notification }) => Event };
        const [notification] = await scope.registration.getNotifications();
        self.dispatchEvent(new scope.NotificationEvent('notificationclick', { notification: notification! }));
      });
      await expect.poll(shown, { timeout: STEP_TIMEOUT_MS }).toEqual([]);
    };
    const fill = noticeOf(STREAM_EVENT.fill, { at: 1, symbol: 'MSFT', currency: 'USD', action: 'SELL', qty: 40, price: 412.5, role: 'stop' })!;
    await touch(fill);
    await phone.getByRole('region', { name: 'Trades', exact: true }).waitFor();
    await touch(noticeOf(STREAM_EVENT.note, { id: 1, kind: 'signal', body: 'MSFT au-dessus de 410.', writtenAt: 1, symbol: 'MSFT' })!);
    await phone.getByRole('region', { name: 'Journal', exact: true }).waitFor();
    expect(await phone.getByRole('radio', { name: /^Signaux/ }).getAttribute('aria-checked')).toBe('true');
    await touch(noticeOf(STREAM_EVENT.analysis, { id: 'gone', symbol: 'MSFT', period: '1D', status: 'done', answer: 'Haussier.' })!);
    await phone.getByRole('region', { name: 'Hermes' }).getByLabel('Question à Hermes').waitFor();
    await touch(noticeOf(STREAM_EVENT.alert, { key: 'margin-low', message: '**Réserve de marge basse**\n12 %.', at: 1 })!);
    await phone.getByRole('region', { name: 'Maintenant' }).waitFor();
    await whole.close();
  });

  it('clears every indicator and every drawing from the chart’s context menu', async () => {
    await open([MA, RSI]);
    const symbol = (await page.getByRole('button', { name: /^Valeur :/ }).getAttribute('aria-label'))!.match(/^Valeur : ([^,]+),/)![1]!;
    const saved = async () => (await (await fetch(`${url}/api/drawings?symbol=${symbol}`)).json()).length as number;
    const line = { id: crypto.randomUUID(), symbol, tool: 'horizontalStraightLine', points: [{ timestamp: Date.now(), value: 100 }], text: null };
    await fetch(`${url}/api/drawings/${line.id}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(line) });
    const [pane] = await panes();
    await page.mouse.click(pane!.left + pane!.width / 2, pane!.top + pane!.height / 2, { button: 'right' });
    const menu = page.getByRole('menu', { name: 'Menu du graphique' });
    await menu.getByRole('menuitem', { name: /^Retirer tous les indicateurs/ }).click();
    await expect.poll(() => stored<unknown[]>('indicators')).toEqual([]);
    await page.getByRole('button', { name: 'Indicateurs', exact: true }).waitFor();
    await page.mouse.click(pane!.left + pane!.width / 2, pane!.top + pane!.height / 2, { button: 'right' });
    await menu.getByRole('menuitem', { name: 'Effacer tous les tracés', exact: true }).click();
    await expect.poll(saved).toBe(0);
    // Escape closes it without doing anything.
    await page.mouse.click(pane!.left + pane!.width / 2, pane!.top + pane!.height / 2, { button: 'right' });
    await page.keyboard.press('Escape');
    await expect.poll(() => menu.count()).toBe(0);
  });

  it('undoes the last action on the chart with Cmd+Z: drawings cleared come back, a plan posed goes', async () => {
    await open();
    const symbol = (await page.getByRole('button', { name: /^Valeur :/ }).getAttribute('aria-label'))!.match(/^Valeur : ([^,]+),/)![1]!;
    const saved = async () => (await (await fetch(`${url}/api/drawings?symbol=${symbol}`)).json()).length as number;
    const line = { id: crypto.randomUUID(), symbol, tool: 'horizontalStraightLine', points: [{ timestamp: Date.now(), value: 100 }], text: null };
    await fetch(`${url}/api/drawings/${line.id}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(line) });
    await page.reload();
    await page.getByRole('button', { name: 'Achat', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Effacer les tracés de cette valeur' }).click();
    await page.getByRole('button', { name: 'Effacer', exact: true }).click();
    await expect.poll(saved).toBe(0);
    await page.mouse.move(5, 5);
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(saved).toBe(1);

    await page.getByRole('button', { name: 'Plan de trade : tous les outils' }).click();
    await page.getByRole('menuitemradio', { name: 'Position longue' }).click();
    await page.getByRole('button', { name: 'Retirer la position longue' }).waitFor();
    await page.mouse.move(5, 5);
    await page.keyboard.press('ControlOrMeta+z');
    await page.getByRole('button', { name: 'Poser une position longue', exact: true }).waitFor();
  });

  it('opens an order alone from the chart, its price dragged on its line; at the market without one; ticked, a trade sized by shares, an order alone again once its tool is taken off', async () => {
    await open();
    await page.getByRole('button', { name: 'Achat', exact: true }).click();
    const order = page.getByRole('dialog', { name: 'Ordre' });
    await order.getByText('Ordre simple').waitFor();
    if (process.env.SHOT) {
      await page.waitForTimeout(400);
      await page.screenshot({ path: process.env.SHOT });
    }
    // At the market at first; a stop has a price.
    expect(await order.getByRole('radio', { name: 'Marché' }).isChecked()).toBe(true);
    await order.getByRole('radio', { name: 'Stop', exact: true }).click();
    // Its price, the last one at first, follows its dashed line dragged on the chart, grabbed by its tag on the right.
    const prix = order.getByRole('textbox', { name: 'Prix' });
    const typed = async () => Number((await prix.inputValue()).replace(/\s/g, '').replace(',', '.'));
    const atFirst = await typed();
    await page.mouse.move(5, 5);
    await page.waitForTimeout(SETTLE_MS);
    const [pane] = await panes();
    const tagX = pane!.left + pane!.width - 40;
    const previewRow = await rowOf(pane!, 'set', tagX);
    expect(previewRow).not.toBeNull();
    await page.mouse.move(tagX, previewRow! + 5);
    await page.mouse.down();
    await page.mouse.move(tagX, previewRow! - 35, { steps: 8 });
    await page.mouse.up();
    if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT.replace('.png', '-drag.png') });
    await expect.poll(typed).toBeGreaterThan(atFirst);
    // At the market: no price to type, nor a line to drag.
    await order.getByRole('radio', { name: 'Marché' }).click();
    await order.getByRole('button', { name: /^Acheter AAPL au marché$/ }).waitFor();
    expect(await prix.count()).toBe(0);
    // Its stop ticked: a price to set, from 2 % under the last one, and the order says it leaves with it.
    await order.getByLabel('Stop', { exact: true }).check();
    await order.getByRole('textbox', { name: 'Prix stop' }).waitFor();
    await order.getByText(/^Ouvre une position, stop à /).waitFor();
    await order.getByLabel('Stop', { exact: true }).uncheck();
    expect(await order.getByRole('textbox', { name: 'Prix stop' }).count()).toBe(0);
    // The shares typed, the send button takes a first click straight from the field.
    await order.getByRole('textbox', { name: 'Actions' }).fill('5');
    await order.getByRole('button', { name: /^Acheter 5 AAPL au marché$/ }).click();
    await page.getByRole('button', { name: 'Revenir au ticket' }).click();
    // « Stop » alone: « Stop limite » is a radio of its own.
    await order.getByRole('radio', { name: 'Stop', exact: true }).click();

    const tool = order.getByLabel("Ordre avec stop et objectif");
    await tool.check();
    if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT.replace('.png', '-trade.png') });
    // The tool on the chart is selected by a click anywhere in its box, its figures included; a click beside lets it go.
    await page.mouse.move(5, 5);
    await page.waitForTimeout(SETTLE_MS);
    const entryRow = await rowOf(pane!, 'set', tagX);
    expect(entryRow).not.toBeNull();
    await page.mouse.click(tagX - 10, entryRow! + 12);
    if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT.replace('.png', '-select.png') });
    await page.getByText('Plan sélectionné : Retour arrière pour le retirer').waitFor();
    await page.mouse.click(pane!.left + pane!.width * 0.6, pane!.top + 10);
    await expect.poll(() => page.getByText('Plan sélectionné', { exact: false }).count()).toBe(0);
    // The stop moved keeps the position's size: the risk it makes changes, not the number of shares.
    const sendLabel = async () => (await page.getByRole('button', { name: /^Acheter / }).textContent()) ?? '';
    expect(await order.getByRole('radiogroup', { name: 'Risque' }).getByRole('radio').nth(1).isChecked()).toBe(true);
    await expect.poll(sendLabel).toMatch(/^Acheter \d/);
    const sizedFirst = await sendLabel();
    const stopField = order.getByRole('textbox', { name: /^Stop/ });
    const stopBefore = Number((await stopField.inputValue()).replace(/\s/g, '').replace(',', '.'));
    await stopField.fill((stopBefore - 1).toFixed(2).replace('.', ','));
    await stopField.press('Enter');
    await expect.poll(() => stopField.inputValue()).toBe((stopBefore - 1).toFixed(2).replace('.', ','));
    expect(await sendLabel()).toBe(sizedFirst);
    const shares = order.getByRole('textbox', { name: 'Quantité' });
    const bar = order.getByRole('slider', { name: 'Risque' });
    const barSays = () => bar.getAttribute('aria-valuetext').then((text) => text?.replace(/\s/g, ' '));
    // The same shares with the stop further: more than the half percent they were sized by.
    expect(await barSays()).toMatch(/^(0,[5-9]\d?|[1-9]\d*(,\d+)?) %$/);
    expect(await barSays()).not.toBe('0,5 %');
    // Seven shares: the size and the bar follow as they are typed.
    await shares.fill('7');
    await page.getByRole('button', { name: /^Acheter 7 / }).waitFor();
    expect(await barSays()).toMatch(/^0,0\d %$/);
    await shares.press('Enter');
    const risk = order.getByRole('radiogroup', { name: 'Risque' });
    expect(await risk.getByRole('radio', { checked: true }).count()).toBe(0);
    // A preset sizes by the risk again.
    await risk.getByRole('radio').first().click();
    await expect.poll(() => page.getByRole('button', { name: /^Acheter 7 / }).count()).toBe(0);
    expect(await barSays()).toBe('0,25 %');
    // The bar held from its start, nothing sized yet, and drawn in one go past the middle and back, let go out of it.
    const track = (await bar.boundingBox())!;
    const [at, row] = [(share: number) => track.x + 8 + (track.width - 16) * share, track.y + track.height / 2];
    await page.mouse.click(at(0), row);
    await expect.poll(barSays).toBe('0 %');
    await page.mouse.down();
    for (const [share, risk] of [[0.125, '0,5 %'], [0.3125, '1,25 %'], [0.5, '2 %'], [0.75, '7,5 %'], [0.25, '1 %']] as const) {
      await page.mouse.move(at(share), row, { steps: 8 });
      await expect.poll(barSays).toBe(risk);
    }
    await page.mouse.move(at(0.25), row + 200);
    await page.mouse.up();
    // The bar pressed at its middle, 2 %, then moved from the keyboard, a notch at a time.
    await page.mouse.click(track.x + track.width / 2, track.y + track.height / 2);
    await expect.poll(barSays).toBe('2 %');
    const tooMuch = order.getByText(/du capital risqué sur un seul trade/);
    expect(await tooMuch.count()).toBe(0);
    await bar.press('ArrowRight');
    await tooMuch.waitFor();
    expect(await barSays()).toBe('2,5 %');
    await bar.press('ArrowLeft');
    await expect.poll(barSays).toBe('2 %');

    await page.mouse.move(5, 5);
    await page.waitForTimeout(SETTLE_MS);
    const [prices] = await panes();
    const x = prices!.left + prices!.width - 40;
    const entry = await rowOf(prices!, 'set', x);
    expect(entry).not.toBeNull();
    await page.mouse.click(x, entry! + 1);
    await page.keyboard.press('Backspace');
    // The tool off the chart, the order goes alone.
    await order.getByText('Ordre simple').waitFor();
    expect(await tool.isChecked()).toBe(false);
  });

  it('adds an interval of the trader’s own from the menu: on the chart at once, pinned in the bar after a reload too, and removed from the list', async () => {
    await open();
    const intervals = page.getByRole('radiogroup', { name: 'Unité de temps' });
    const add = async (count: string) => {
      await page.getByRole('button', { name: 'Toutes les unités de temps' }).click();
      await page.getByRole('button', { name: 'Autre…' }).click();
      await page.getByRole('textbox', { name: 'Unité de temps' }).fill(count);
      await page.getByRole('button', { name: 'Appliquer', exact: true }).click();
    };
    await add('45');
    await intervals.getByRole('radio', { name: '45 minutes', checked: true }).waitFor();
    // One the desk already lists, typed there, is pinned as well.
    await add('30');
    await intervals.getByRole('radio', { name: '30 minutes', checked: true }).waitFor();
    // Each change goes to the engine a moment later: the last one kept, before the page is read again.
    const kept = page.waitForResponse((response) => response.request().method() === 'PUT' && response.url().endsWith(`${API.prefs}/chart`) && (response.request().postData() ?? '').includes('"period":"1h"'));
    await intervals.getByRole('radio', { name: '1 heure' }).click();
    await kept;
    await page.reload();
    await intervals.getByRole('radio', { name: '1 heure', checked: true }).waitFor();
    expect(await intervals.getByRole('radio', { name: /^(30|45) minutes$/ }).count()).toBe(2);
    await page.getByRole('button', { name: 'Toutes les unités de temps' }).click();
    await page.getByRole('button', { name: 'Retirer 45 minutes de la liste' }).click();
    await intervals.getByRole('radio', { name: '45 minutes' }).waitFor({ state: 'detached' });
    expect(await page.getByRole('button', { name: '45 minutes', exact: true }).count()).toBe(0);
  });

  it('asks the extended hours from the session switch, and the views stay in the left column', async () => {
    await open();
    if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
    const extended = page.waitForRequest((request) => request.url().includes('/api/bars?') && request.url().includes('session=extended'));
    const sessions = page.getByRole('radiogroup', { name: 'Séance' });
    expect(await sessions.getByRole('radio', { name: 'RTH' }).getAttribute('aria-checked')).toBe('true');
    await sessions.getByRole('radio', { name: 'ETH' }).click();
    await extended;
    expect(await sessions.getByRole('radio', { name: 'ETH' }).getAttribute('aria-checked')).toBe('true');
    await page.getByRole('navigation', { name: 'Vues' }).getByRole('radio', { name: 'Trades' }).click();
    await page.getByRole('navigation', { name: 'Vues' }).getByRole('radio', { name: 'Graphique' }).click();
  });

  it('says it loads the trades in the middle of their view', async () => {
    await open();
    await page.route(/\/api\/trades$/, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      await route.continue();
    });
    await page.getByRole('navigation', { name: 'Vues' }).getByRole('radio', { name: 'Trades' }).click();
    const loading = page.getByRole('status').filter({ hasText: 'Chargement des trades…' });
    await loading.waitFor();
    if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
    const [box, view] = [await loading.boundingBox(), await page.getByRole('region', { name: 'Trades' }).boundingBox()];
    expect(Math.abs(box!.x + box!.width / 2 - (view!.x + view!.width / 2))).toBeLessThan(4);
    await page.getByRole('heading', { name: 'Trades' }).waitFor();
  });

  it("shows Wall Street's time and the browser's own in the top bar", async () => {
    await page.setViewportSize(WIDE_VIEWPORT);
    await open();
    const time = (label: string) => page.getByRole('timer', { name: `Heure ${label}` }).locator('span').last().textContent();
    const [newYork, paris] = [await time('New York'), await time('Paris')];
    // Opened as a browser in Paris: five or six hours ahead of New York, whatever the day.
    const hours = (text: string | null) => Number(text!.slice(0, 2));
    expect([5, 6]).toContain((hours(paris) - hours(newYork) + 24) % 24);
  });

  it("opens the trade tool's settings on a double click: a change shows at once, cancelling puts the plan back", async () => {
    await open();
    await trade();
    await page.mouse.move(5, 5);
    await page.waitForTimeout(SETTLE_MS);
    const [prices] = await panes();
    const x = prices!.left + prices!.width - 40;
    const entry = await rowOf(prices!, 'set', x);
    expect(entry).not.toBeNull();
    await dblclickLine(prices!, 'set', x, { dy: 1, dialog: 'Plan de trade' });
    const settings = page.getByRole('dialog', { name: 'Plan de trade' });
    await settings.waitFor();
    // Caught by its title and moved off the chart, it stays open; pushed past the window, some of it stays on screen.
    // Measured once its opening slide is over.
    await page.waitForTimeout(DIALOG_OPENING_MS);
    const title = settings.getByRole('heading', { name: 'Plan de trade' });
    const box = (await settings.boundingBox())!;
    const grip = (await title.boundingBox())!;
    await page.mouse.move(grip.x + 5, grip.y + 5);
    await page.mouse.down();
    await page.mouse.move(grip.x - 200, grip.y + 120, { steps: 6 });
    await page.mouse.up();
    const movedBox = (await settings.boundingBox())!;
    expect(Math.round(movedBox.x - box.x)).toBe(-205);
    expect(Math.round(movedBox.y - box.y)).toBe(115);
    // Always caught by its title, as a hand does: a press elsewhere in it moves nothing.
    const titleThere = (await title.boundingBox())!;
    await page.mouse.move(titleThere.x + 10, titleThere.y + 5);
    await page.mouse.down();
    await page.mouse.move(-2000, -2000, { steps: 4 });
    await page.mouse.up();
    const pushed = (await settings.boundingBox())!;
    expect(pushed.y).toBeGreaterThanOrEqual(0);
    expect(pushed.x + pushed.width).toBeGreaterThanOrEqual(64);
    expect(await settings.isVisible()).toBe(true);
    // Caught again by what is left on screen, and brought back to the middle.
    const titleLeft = (await title.boundingBox())!;
    const [fromX, fromY] = [titleLeft.x + titleLeft.width - 10, titleLeft.y + 5];
    await page.mouse.move(fromX, fromY);
    await page.mouse.down();
    await page.mouse.move(fromX + (box.x - pushed.x), fromY + (box.y - pushed.y), { steps: 6 });
    await page.mouse.up();
    const back = (await settings.boundingBox())!;
    expect(Math.abs(back.x - box.x) + Math.abs(back.y - box.y)).toBeLessThan(2);
    const stopField = settings.getByRole('textbox', { name: /^Stop/ });
    // The rest of the page is inert while the dialog is open: the ticket is read once it is closed.
    const ticketStop = page.getByRole('dialog', { name: 'Ordre' }).getByRole('textbox', { name: /^Stop/ });
    const before = await stopField.inputValue();
    // Lower by a couple of euros, typed as the trader would.
    const lower = String(Number(before.replace(/\s/g, '').replace(',', '.')) - 2).replace('.', ',');
    await stopField.fill(lower);
    await stopField.press('Enter');
    await settings.getByRole('button', { name: 'Annuler' }).click();
    await expect.poll(() => ticketStop.inputValue()).toBe(before);

    await dblclickLine(prices!, 'set', x, { dy: 1, dialog: 'Plan de trade' });
    await settings.getByLabel('Stop').fill(lower);
    await settings.getByLabel('Stop').press('Enter');
    await settings.getByRole('button', { name: 'Valider' }).click();
    await expect.poll(() => ticketStop.inputValue()).toBe(lower);

    // Every figure hidden, the box keeps its zones and lines: the stop's chip goes, its red with it but the line's.
    await page.mouse.move(5, 5);
    const shown = await pixels(prices!, 'critical');
    await dblclickLine(prices!, 'set', x, { dy: 1, dialog: 'Plan de trade' });
    for (const figure of ['Prix', 'Gain et perte prévus', 'R', '% depuis l’entrée', 'Écart en ATR', 'Écart en ADR', 'Nombre d’actions']) await settings.getByLabel(figure, { exact: true }).uncheck();
    await settings.getByRole('button', { name: 'Valider' }).click();
    await page.mouse.move(5, 5);
    await expect.poll(() => pixels(prices!, 'critical')).toBeLessThan(shown / 2);
    const bare = await pixels(prices!, 'critical');
    // The line, though: thin, it may fall between two rows of pixels and be blended in both, which rowOf still reads.
    await expect.poll(() => rowOf(prices!, 'critical', x, true)).not.toBeNull();
    // One figure back, its price: the stop's chip with it (a stop shows no R, always one).
    await dblclickLine(prices!, 'set', x, { dy: 1, dialog: 'Plan de trade' });
    await settings.getByLabel('Prix', { exact: true }).check();
    await settings.getByRole('button', { name: 'Valider' }).click();
    await page.mouse.move(5, 5);
    await expect.poll(() => pixels(prices!, 'critical')).toBeGreaterThan(bare + 100);
  });

  it('keeps the plan posed on each stock: another chart and back, then a reload, find it again', async () => {
    await open();
    const shown = async () => (await page.getByRole('button', { name: /^Valeur :/ }).getAttribute('aria-label'))!.match(/^Valeur : ([^,]+),/)![1]!;
    const pick = async (query: string, symbol: string) => {
      await page.getByRole('button', { name: /Changer de valeur/ }).click();
      await page.getByRole('combobox', { name: 'Ticker, nom ou ISIN de la valeur' }).fill(query);
      await page.getByRole('option', { name: new RegExp(`^${symbol}\\b`) }).click();
      await page.getByRole('button', { name: new RegExp(`^Valeur : ${symbol}`) }).waitFor();
    };
    const first = await shown();
    const other = first === 'NVDA' ? 'MSFT' : 'NVDA';
    await trade();
    const planned = page.getByRole('button', { name: new RegExp(`^Acheter .*${first}`) });
    await planned.waitFor();

    await pick(other, other);
    await expect.poll(() => page.getByRole('button', { name: /^Acheter / }).count()).toBe(0);
    await pick(first, first);
    await planned.waitFor();
    // The window closed by the reload, the plan waits in it.
    await page.reload();
    await page.getByRole('button', { name: 'Achat', exact: true }).click();
    await planned.waitFor();
  });

  it('shows the news as they come, counts the unread ones on the tab, and filters them by category', async () => {
    // Alpaca's stream played by hand: the feed reads what it is sent, as from the socket.
    let hear = (_messages: unknown[]) => {};
    const socket = {
      send() {},
      close() {},
      set onmessage(handler: (event: { data: string }) => void) {
        hear = (messages) => handler({ data: JSON.stringify(messages) });
      },
    };
    const dir = mkdtempSync(join(tmpdir(), 'news-'));
    const feed = createNewsFeed({ key: 'k', secret: 's', file: join(dir, 'news.json'), now: Date.now, log: () => {}, connect: () => socket as unknown as WebSocket, fetchNews: async () => ({ news: [], next: null }) });
    const headline = (id: number, section: string, text: string, symbols = ['AAPL']) => ({ T: 'n', id, headline: text, summary: '', url: `https://www.benzinga.com/${section}/${id}`, symbols, created_at: new Date().toISOString() });
    hear([{ T: 'success', msg: 'authenticated' }, headline(1, 'markets/market-summary', 'Nasdaq closes at a record high')]);
    await app.close();
    // AAPL held: its fill in the journal the Simulation reads as it opens.
    createExecutionStore(db).record([{ execId: 'aapl', permId: 1, orderRef: null, symbol: 'AAPL', currency: 'USD', side: 'BUY', qty: 20, price: 180, executedAt: Date.now() - 3_600_000, fxToBase: 1, commission: 1 }]);
    ({ app, url } = await serveSimulation(db, WEB_ROOT, { news: feed }));
    await open();
    const tabs = page.getByRole('radiogroup', { name: 'Colonne de droite' });
    // Never opened in this browser: the headline already there is unread.
    await tabs.getByRole('radio', { name: 'News 1 non lue' }).click();
    const panel = page.getByRole('complementary', { name: 'Colonne de droite' });
    await panel.getByText('En direct').waitFor();
    await panel.getByText('Nasdaq closes at a record high').waitFor();
    hear([headline(2, 'economics/macro-economic-events', 'CPI rises 0.3% in October', ['NVDA'])]);
    await panel.getByText('CPI rises 0.3% in October').waitFor({ timeout: PUSH_DELAY_MS + 2_000 });
    await panel.getByRole('button', { name: 'Macro' }).click();
    await expect.poll(() => panel.getByText('Nasdaq closes at a record high').count()).toBe(0);
    await panel.getByRole('button', { name: 'Macro ✕' }).click();
    await panel.getByText('Nasdaq closes at a record high').waitFor();
    await tabs.getByRole('radio', { name: 'News', exact: true }).waitFor();
    // Arrived while the lists are on screen: counted on the tab until the news are open again.
    await tabs.getByRole('radio', { name: 'Watchlists' }).click();
    hear([headline(3, 'crypto/cryptocurrency', 'Bitcoin slides after CPI', ['BTCUSD'])]);
    await tabs.getByRole('radio', { name: 'News 1 non lue' }).waitFor({ timeout: PUSH_DELAY_MS + 2_000 });
    await tabs.getByRole('radio', { name: 'News 1 non lue' }).click();
    await panel.getByText('Bitcoin slides after CPI').waitFor();
    await tabs.getByRole('radio', { name: 'News', exact: true }).waitFor();
    // Lit once as it is read, not again each time the tab comes back.
    await expect.poll(() => panel.locator('.news-fresh').count(), { timeout: 6_000 }).toBe(0);
    await tabs.getByRole('radio', { name: 'Watchlists' }).click();
    await tabs.getByRole('radio', { name: 'News', exact: true }).click();
    expect(await panel.locator('.news-fresh').count()).toBe(0);
    // Mes valeurs: AAPL is held; NVDA is in the lists only, BTCUSD in none.
    await panel.getByRole('button', { name: 'Mes positions' }).click();
    await expect.poll(() => panel.getByText('Bitcoin slides after CPI').count()).toBe(0);
    expect(await panel.getByText('CPI rises 0.3% in October').count()).toBe(0);
    await panel.getByText('Nasdaq closes at a record high').waitFor();
    await panel.getByRole('button', { name: 'Mes positions' }).click();
    await panel.getByText('Bitcoin slides after CPI').waitFor();
    feed.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('opens on the desk password and closes its session from the settings', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'desk-auth-'));
    const authPath = join(dir, 'desk-auth.json');
    setDeskPassword(authPath, 'mot de passe du poste');
    await app.close();
    ({ app, url } = await serveSimulation(db, WEB_ROOT, { auth: createDeskAuth(authPath, Date.now) }));
    await page.goto(url);
    const password = page.getByLabel('Mot de passe');
    await password.fill('faux');
    await page.getByRole('button', { name: 'Ouvrir le poste' }).click();
    await page.getByText('Mot de passe incorrect.').waitFor();
    // The wrong one is selected again: typing replaces it.
    await page.keyboard.type('mot de passe du poste');
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: 'Achat', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Réglages' }).click();
    await page.getByRole('button', { name: 'Se déconnecter' }).click();
    await page.getByRole('button', { name: 'Ouvrir le poste' }).waitFor();
    // Closed at the engine too: a reload asks again.
    await page.reload();
    await page.getByRole('button', { name: 'Ouvrir le poste' }).waitFor();
    rmSync(dir, { recursive: true, force: true });
  });
  // The stock on screen: its ticker as the top bar's button reads it.
  const shownSymbol = async () => (await page.getByRole('button', { name: /^Valeur :/ }).getAttribute('aria-label'))!.match(/^Valeur : ([^,]+),/)![1]!;
  const pickStock = async (symbol: string) => {
    if ((await shownSymbol()) === symbol) return;
    await page.getByRole('button', { name: /Changer de valeur/ }).click();
    await page.getByRole('combobox', { name: 'Ticker, nom ou ISIN de la valeur' }).fill(symbol);
    await page.getByRole('option', { name: new RegExp(`^${symbol}\\b`) }).click();
    await page.getByRole('button', { name: new RegExp(`^Valeur : ${symbol}`) }).waitFor();
  };
  // The engine again, on the account the test runs on, with other options.
  const restart = async (options: Parameters<typeof serveSimulation>[2]) => {
    await app.close();
    ({ app, url } = ibkr ? await serveDesk(db, new ScriptedBroker({ now: Date.now }), WEB_ROOT, options) : await serveSimulation(db, WEB_ROOT, options));
  };

  // Counted from the desk's day, as the page counts « dans N jours »: UTC's date is a day behind late in the Paris evening.
  const dayFromToday = (days: number) => addDays(deskDay(Date.now()), days);

  it('comes back on the stock on screen after a reload', async () => {
    await open();
    const other = (await shownSymbol()) === 'NVDA' ? 'MSFT' : 'NVDA';
    await pickStock(other);
    await page.reload();
    await page.getByRole('button', { name: new RegExp(`^Valeur : ${other}`) }).waitFor();
  });

  it('makes a picture of a closed trade, its amount left out until it is ticked, and saves it', async () => {
    const fill = (execId: string, side: 'BUY' | 'SELL', price: number, minutesAgo: number) => ({
      execId, permId: minutesAgo, orderRef: null, symbol: 'MSFT', currency: 'USD' as const, side, qty: 10, price, executedAt: Date.now() - minutesAgo * 60_000, fxToBase: 1, commission: 1,
    });
    createExecutionStore(db).record([fill('t1', 'BUY', 410, 120), fill('t2', 'SELL', 414, 60)]);
    await open();
    await page.getByRole('radio', { name: 'Trades' }).click();
    await page.getByRole('button', { name: 'Image du trade MSFT' }).click();
    const card = page.getByRole('dialog', { name: 'Image du trade' });
    const picture = card.getByRole('img', { name: 'Aperçu de l’image du trade MSFT' });
    await expect.poll(() => picture.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
    const amount = card.getByRole('checkbox', { name: /^Montrer le résultat en/ });
    expect(await amount.isChecked()).toBe(false);
    const without = await picture.getAttribute('src');
    await amount.check();
    // Drawn again with it: another image.
    await expect.poll(() => picture.getAttribute('src')).not.toBe(without);
    const saved = page.waitForEvent('download');
    await card.getByRole('button', { name: 'Enregistrer' }).click();
    const download = await saved;
    expect(download.suggestedFilename()).toMatch(/MSFT.*\.png$/);
    expect(readFileSync(await download.path()).subarray(1, 4).toString()).toBe('PNG');
  });

  it('marks the trades still open in the trades view, with nothing to unfold under a row', async () => {
    const fill = (execId: string, symbol: string, side: 'BUY' | 'SELL', qty: number, price: number, minutesAgo: number) => ({
      execId, permId: minutesAgo, orderRef: null, symbol, currency: 'USD' as const, side, qty, price, executedAt: Date.now() - minutesAgo * 60_000, fxToBase: 1, commission: 1,
    });
    // MSFT bought and sold; AAPL bought, the 30 shares the Simulation holds once it reads its journal again.
    createExecutionStore(db).record([fill('t1', 'MSFT', 'BUY', 10, 410, 120), fill('t2', 'MSFT', 'SELL', 10, 414, 60), fill('a1', 'AAPL', 'BUY', 30, 180.5, 30)]);
    await restart({});
    await open();
    await page.getByRole('radio', { name: 'Trades' }).click();
    const open_ = page.getByRole('row').filter({ hasText: 'en cours' });
    await open_.first().waitFor();
    expect(await open_.filter({ hasText: 'AAPL' }).count()).toBe(1);
    expect(await page.getByRole('row').filter({ hasText: 'MSFT' }).filter({ hasText: 'en cours' }).count()).toBe(0);
    expect(await page.getByRole('button', { name: /Ouvrir la thèse/ }).count()).toBe(0);
  });

  it('imports the two Fortuneo statements in the Analyse view, reads the PEA apart from the account, and takes them out', async () => {
    const titres = ["libellé;Opération;Place;Date;Qté;Prix d'éxé;Montant brut;Courtage;Montant net;Devise", 'TESTCO;Vente comptant;PAR;01/09/2026;4;150,00;600,00;-2,00;598,00;EUR', 'TESTCO;Taxe sur transactions financieres;PAR;05/01/2026;10;;-3,00;0,00;-3,00;EUR', 'TESTCO;Achat comptant;PAR;05/01/2026;10;100,00;-1 000,00;-2,00;-1 002,00;EUR'].join('\r\n');
    const cash = ['Date opération;Date valeur;libellé;Débit;Crédit', '02/01/2026;02/01/2026;Versement especes;;5000,00'].join('\r\n');
    await open();
    await page.getByRole('radio', { name: 'Performance' }).click();
    await page.getByRole('heading', { name: 'Performance' }).first().waitFor();
    // Named nowhere on a desk that holds no statement.
    expect(await page.getByRole('radio', { name: 'Relevés importés' }).count()).toBe(0);
    const held = await fetch(`${url}/api/statements/fortuneo/files`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'HistoriqueOperationsBourse.csv', content: cash }) });
    expect(held.ok).toBe(true);
    await open();
    await page.getByRole('radio', { name: 'Performance' }).click();
    await page.getByRole('radio', { name: 'Relevés importés' }).click();
    await page.getByRole('radio', { name: 'DeGiro' }).click();
    await page.getByText(/Aucun relevé\./).waitFor();
    await page.getByRole('radio', { name: 'Fortuneo' }).click();
    // As Fortuneo writes them: Windows-1252.
    await page.locator('input[type=file]').setInputFiles([
      { name: 'HistoriqueOperationsPEATitres.csv', mimeType: 'text/csv', buffer: Buffer.from(titres, 'latin1') },
    ]);
    await page.getByText('1 relevé importé.').waitFor();
    await page.getByRole('cell', { name: 'Opérations sur titres' }).waitFor();
    await page.getByRole('cell', { name: 'Espèces' }).waitFor();
    const tile = (label: string) => page.getByText(label, { exact: true }).locator('xpath=following-sibling::span[1]');
    expect((await tile('Résultat net').innerText()).replace(/\s/g, ' ')).toBe('+196 €');
    expect((await tile('Résultat des ventes').innerText()).replace(/\s/g, ' ')).toBe('+196 €');
    // The deposit, less the purchase and its tax, plus the sale.
    expect((await tile('Espèces').innerText()).replace(/\s/g, ' ')).toBe('4 593 €');
    await page.getByRole('row').filter({ hasText: '2026' }).filter({ hasText: '+5 000 €' }).waitFor();
    // Every operation in one CSV, the link the page offers.
    expect(await page.getByRole('link', { name: 'Exporter en un CSV' }).getAttribute('href')).toBe('/api/statements/fortuneo/operations.csv');
    const csv = await (await fetch(`${url}/api/statements/fortuneo/operations.csv`)).text();
    expect(csv.split('\r\n')).toHaveLength(1 + 4 + 1);
    expect(csv).toContain('01/09/2026;;Titres;Vente comptant;TESTCO;PAR;4;150;600;-2;598;EUR');
    // Imported again: kept once.
    await page.locator('input[type=file]').setInputFiles([{ name: 'again.csv', mimeType: 'text/csv', buffer: Buffer.from(cash, 'latin1') }]);
    await page.getByText('Déjà importé : again.csv.').waitFor();
    expect(await page.getByRole('button', { name: 'Retirer' }).count()).toBe(2);
    for (let left = 2; left > 0; left--) {
      await page.getByRole('button', { name: 'Retirer' }).first().click();
      await expect.poll(() => page.getByRole('button', { name: 'Retirer' }).count()).toBe(left - 1);
    }
    await page.getByText(/Aucun relevé\./).waitFor();
  });

  it('says each fill at the foot of the screen as the engine reads it, a stop hit in red', async () => {
    const pushes = createPushFeed();
    await restart({ pushes: pushes.feed });
    await open();
    const notice = page.getByRole('status').filter({ hasText: 'stop exécuté' });
    const hit = { execId: 'x', permId: 1, orderRef: null, symbol: 'AAPL', currency: 'USD', side: 'SELL', qty: 30, price: 178.6, executedAt: Date.now(), fxToBase: 1, commission: 1 } satisfies BrokerExecution;
    // Pushed until the page's stream has it: the stream opens with the page.
    await expect.poll(async () => (pushes.push(STREAM_EVENT.fill, fillEvent(hit, 'stop')), notice.count()), { timeout: 10_000 }).toBeGreaterThan(0);
    expect((await notice.innerText()).replace(/\s/g, ' ')).toBe('AAPL : stop exécuté, 30 actions à 178,60 $US.');
    expect(await notice.getAttribute('class')).toContain('border-critical');
  });

  it('tells a note Hermes keeps while the page is open, counts it, and opens it in its section of the journal', async () => {
    const pushes = createPushFeed();
    await restart({ pushes: pushes.feed });
    await open();
    const body = 'Signal du jour : META, un rapport battu.';
    const writtenAt = Date.now();
    const id = Number(db.prepare('INSERT INTO coaching_note (kind, body, written_at, symbol) VALUES (?, ?, ?, ?)').run('signal', body, writtenAt, 'META').lastInsertRowid);
    const notice = page.getByRole('status').filter({ hasText: 'Hermes : Signal du jour sur META' });
    await expect.poll(async () => (pushes.push(STREAM_EVENT.note, { id, kind: 'signal', body, writtenAt, symbol: 'META' }), notice.count()), { timeout: 10_000 }).toBeGreaterThan(0);
    await page.getByRole('radio', { name: 'Journal, 1 note non lue' }).waitFor();
    await notice.getByRole('button', { name: /^Hermes : Signal du jour sur META/ }).click();
    await page.getByRole('heading', { name: 'Journal de Hermes' }).waitFor();
    expect(await page.getByRole('radiogroup', { name: 'Notes montrées' }).getByRole('radio', { checked: true }).innerText()).toMatch(/^Signaux/);
    await page.getByRole('listitem').filter({ hasText: body }).getByText('Nouveau').waitFor();
    await page.getByRole('radio', { name: 'Journal', exact: true }).waitFor();
  });

  it('answers a message typed to Hermes in his window, and carries out on the page what he does meanwhile', async () => {
    const pushes = createPushFeed();
    const deskVoice = createDeskVoice((event) => pushes.push(STREAM_EVENT.voice, event));
    const asked: string[] = [];
    const hermes = createServer((request, response) => {
      let body = '';
      request.on('data', (chunk) => (body += chunk));
      request.on('end', () => {
        asked.push(body);
        deskVoice.command({ kind: 'show', period: '1h' }, '1h');
        response.end(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Te voilà en une heure.' } }] })}\n\n`);
      });
    });
    await new Promise<void>((resolve) => hermes.listen(0, '127.0.0.1', resolve));
    try {
      const { port } = hermes.address() as AddressInfo;
      const { broker } = await simulationOn(db);
      await app.close();
      const desk = createDesk(db, broker, Date.now, { voice: deskVoice, hermesDesk: { url: `http://127.0.0.1:${port}`, key: 'k' }, onAnalysis: (analysis) => pushes.push(STREAM_EVENT.analysis, analysis) });
      ({ app, url } = await serveDesk(db, broker, WEB_ROOT, { ...desk, pushes: pushes.feed }));
      await open();
      await page.getByTitle(/^Demander à Hermes/).first().click();
      await page.getByLabel('Question à Hermes').fill('Passe en une heure');
      await page.getByRole('button', { name: 'Envoyer', exact: true }).click();
      await page.getByText('Te voilà en une heure.').first().waitFor();
      await expect.poll(async () => JSON.parse((await page.evaluate((key) => localStorage.getItem(key), CHART_PREFS)) ?? '{}').period).toBe('1h');
      expect(asked).toHaveLength(1);
      expect(asked[0]).toContain('His record on this account');
    } finally {
      hermes.closeAllConnections();
      hermes.close();
    }
  });

  it('poses a price alert from the chart menu, moves it on its line, notes it and sets it on a close in its window, says it reached in amber, and removes it with its button', async () => {
    const pushes = createPushFeed();
    await restart({ pushes: pushes.feed });
    await open();
    const symbol = (await page.getByRole('button', { name: /^Valeur :/ }).getAttribute('aria-label'))!.match(/^Valeur : ([^,]+),/)![1]!;
    const alerts = async () => (await (await fetch(`${url}/api/price-alerts`)).json()) as PriceAlert[];
    const [pane] = await panes();
    const amber = await pixels(pane!, 'warning');
    const x = pane!.left + pane!.width / 3;
    const y = Math.round(pane!.top + pane!.height * 0.4);
    await page.mouse.click(x, y, { button: 'right' });
    await page.getByRole('menu', { name: 'Menu du graphique' }).getByRole('menuitem', { name: /^Créer une alerte à \d/ }).click();
    await expect.poll(async () => (await alerts()).length).toBe(1);
    const [posed] = await alerts();
    expect(posed!.symbol).toBe(symbol);
    await expect.poll(() => pixels(pane!, 'warning')).toBeGreaterThan(amber);
    // Dragged up its line: a higher price.
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y - 40, { steps: 8 });
    await page.mouse.up();
    await expect.poll(async () => (await alerts())[0]?.price ?? 0).toBeGreaterThan(posed!.price);
    // Double-clicked, its window: its price as it is, a note to send with it.
    await page.mouse.dblclick(x, y - 40);
    const settings = page.getByRole('dialog', { name: 'Alerte de prix' });
    await settings.getByLabel('Message').fill('Cassure du range');
    await settings.getByLabel('À chaque franchissement').check();
    // Reached by a bar's close, not a touch.
    await settings.getByLabel('Condition').selectOption({ label: 'À la clôture 1 h' });
    await settings.getByRole('button', { name: 'Enregistrer' }).click();
    await expect.poll(async () => (await alerts())[0]).toMatchObject({ note: 'Cassure du range', repeat: true, closeUnit: '1h' });
    // Reached: a card at the top right, in amber, until closed.
    const notice = page.getByRole('alert').filter({ hasText: `${symbol} : alerte` });
    const reached = { ...posed!, triggeredAt: Date.now(), triggeredPrice: posed!.price };
    await expect.poll(async () => (pushes.push(STREAM_EVENT.priceAlert, reached), notice.count()), { timeout: 10_000 }).toBeGreaterThan(0);
    expect(await notice.getAttribute('class')).toContain('border-warning');
    await notice.getByRole('button', { name: 'Fermer l’alerte' }).click();
    await expect.poll(() => notice.count()).toBe(0);
    // Its button, at the line's right end, removes it.
    const LABEL_INSET = 8;
    await page.mouse.click(pane!.left + pane!.width - LABEL_INSET - 12, y - 40);
    await expect.poll(async () => (await alerts()).length).toBe(0);
  });

  it('keeps the Hermes alert route from the settings, and asks for the Flex token the first time', async () => {
    await open();
    await page.getByRole('button', { name: 'Réglages' }).click();
    // In Notifications, its own form: the other routes stay folded in Hermes.
    const discord = page.getByRole('form', { name: 'Alertes sur Discord' });
    await discord.getByLabel('Envoyer les alertes').check();
    await discord.getByLabel('Adresse du webhook').fill('http://127.0.0.1:8644/webhooks/flight-desk');
    await discord.getByLabel('Secret du webhook').fill('un-secret-de-route-16');
    await discord.getByRole('button', { name: 'Enregistrer', exact: true }).click();
    await discord.getByText('Enregistré.', { exact: true }).waitFor();
    const saved = JSON.parse((db.prepare("SELECT value_json AS v FROM desk_setting WHERE key = 'hermes'").get() as { v: string }).v);
    expect(saved.alerts).toMatchObject({ enabled: true, url: 'http://127.0.0.1:8644/webhooks/flight-desk' });

    await page.getByLabel('Identifiant de la requête').fill('123456');
    await page.getByRole('button', { name: 'Enregistrer et relever' }).click();
    await page.getByText('Donne le jeton du Flex Web Service.').waitFor();
  });

  it('counts in the month of observation the limits changed during it, with their reasons', async () => {
    await open();
    await page.getByRole('radio', { name: 'Règles' }).click();
    await page.getByRole('button', { name: 'Démarrer' }).click();
    await page.getByRole('heading', { name: /^Mois d'observation, jour 1 sur 30$/ }).waitFor();
    // The limit's own row, not the observation's line about it once changed.
    const limits = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Limites de risque' }) });
    const dayLoss = limits.getByRole('listitem').filter({ hasText: 'Perte du jour' });
    await dayLoss.getByRole('button', { name: 'Modifier' }).click();
    await dayLoss.getByLabel('Nouvelle valeur').fill('2,5');
    await dayLoss.getByRole('button', { name: 'Enregistrer' }).click();
    await dayLoss.getByLabel('Pourquoi tu la changes').fill('Plus de marge après deux pertes');
    await dayLoss.getByRole('button', { name: 'Enregistrer' }).click();
    await dayLoss.getByText(/^2,5\s%$/).waitFor();
    // Counted at once, without a reload.
    await page.getByText('Limites modifiées').waitFor();
    await page.getByText('Plus de marge après deux pertes').first().waitFor();
    db.prepare("DELETE FROM desk_setting WHERE key = 'observation'").run();
  });

  it('switches the logarithmic scale from the bar and with Alt+L', async () => {
    await open();
    const log = page.getByRole('button', { name: 'Échelle logarithmique', exact: true });
    expect(await log.getAttribute('aria-pressed')).toBe('false');
    await log.click();
    await expect.poll(() => log.getAttribute('aria-pressed')).toBe('true');
    expect(await stored<string>('priceScale')).toBe('logarithm');
    await page.keyboard.press('Alt+KeyL');
    await expect.poll(() => stored<string>('priceScale')).toBe('normal');
    expect(await log.getAttribute('aria-pressed')).toBe('false');
  });

  it('takes the chart as an image from the camera or Alt+S, shows it, then downloads it under its name or copies it', async () => {
    await open([RSI]);
    const symbol = (await page.getByRole('button', { name: /^Valeur :/ }).getAttribute('aria-label'))!.match(/^Valeur : ([^,]+),/)![1]!;
    const preview = page.getByRole('dialog', { name: 'Capture du graphique' });
    await page.getByRole('button', { name: 'Capture du graphique' }).click();
    // Seen first: the image itself, under its name.
    const image = preview.getByRole('img');
    await image.waitFor();
    await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
    if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT.replace('.png', '-preview.png') });
    const saved = page.waitForEvent('download');
    await preview.getByRole('button', { name: 'Télécharger' }).click();
    const download = await saved;
    expect(download.suggestedFilename()).toMatch(new RegExp(`^${symbol.replace('.', '\\.')}_15m_\\d{4}-\\d{2}-\\d{2}_\\d{2}-\\d{2}\\.png$`));
    const file = await download.path();
    const png = readFileSync(file);
    // A PNG, as wide as the chart and taller by its band.
    expect(png.subarray(1, 4).toString()).toBe('PNG');
    const [prices] = await panes();
    expect(png.readUInt32BE(16)).toBeGreaterThanOrEqual(Math.floor(prices!.width));
    if (process.env.SHOT) copyFileSync(file, process.env.SHOT);
    await expect.poll(() => preview.isVisible()).toBe(false);
    // Alt+S, as on TradingView: the same preview; closed, nothing leaves.
    await page.mouse.move(5, 5);
    await page.keyboard.press('Alt+KeyS');
    await preview.getByRole('img').waitFor();
    await preview.getByRole('button', { name: 'Fermer' }).click();
    await expect.poll(() => preview.isVisible()).toBe(false);
    // Copied, for pasting elsewhere.
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.keyboard.press('Alt+KeyS');
    await preview.getByRole('button', { name: 'Copier' }).click();
    await page.getByRole('status').filter({ hasText: 'Image du graphique copiée.' }).waitFor();
    expect(await page.evaluate(async () => (await navigator.clipboard.read())[0]!.types)).toContain('image/png');
  });

  it('arms the ruler from the left bar, and the indicators window lists no tool', async () => {
    await open();
    await page.getByRole('button', { name: /^Indicateurs/ }).click();
    const catalog = page.getByRole('dialog', { name: 'Indicateurs' });
    await catalog.getByRole('button', { name: 'Sur le graphique' }).waitFor();
    expect(await catalog.getByRole('button', { name: 'Outils' }).count()).toBe(0);
    await page.keyboard.press('Escape');
    await expect.poll(() => catalog.isVisible()).toBe(false);
    // In its family's menu, the zones' and measures'; picked, it takes the family's button, armed.
    await page.getByRole('button', { name: 'Zones et mesure : tous les outils' }).click();
    await page.getByRole('menuitem', { name: 'Mesure : prix, %, bougies et durée' }).or(page.getByRole('menuitemradio', { name: 'Mesure : prix, %, bougies et durée' })).first().click();
    const ruler = page.getByRole('button', { name: 'Mesure : prix, %, bougies et durée' });
    await expect.poll(() => ruler.getAttribute('aria-pressed')).toBe('true');
  });

  it('glides to the calendar from the row of anchors of the performance page', async () => {
    // The page's last part here: on a screen shorter than what is under its heading, the row can bring it up.
    const height = 700;
    await page.setViewportSize({ ...VIEWPORT, height });
    await open();
    await page.getByRole('radio', { name: 'Performance' }).click();
    await page.getByRole('navigation', { name: 'Parties de la page' }).getByRole('link', { name: 'Calendrier' }).click();
    const heading = page.getByRole('heading', { name: 'Calendrier', exact: true });
    await heading.waitFor();
    await expect.poll(async () => (await heading.boundingBox())?.y ?? 9999).toBeLessThan(height / 2);
  });

  // What only an IBKR account has, on the IBKR double (an account in euros): positions and orders placed outside the
  // desk, a Paris stock found by its ISIN, a cash index and a continuous future charted, and the company's reports and
  // fundamentals, which Eulerpool gives by ISIN. The Simulation has none of these: Alpaca prices US stocks only, names
  // no ISIN, and its account holds what the desk filled.
  describe('on an IBKR account', () => {
    beforeEach(async () => {
      ibkr = true;
      await restart({});
    });

    it("confirms a stop moved on the chart from its line, and asks before closing the position from its cross", async () => {
      // A bracket of the desk on AIR under the market, its stop within the candles shown (the price axis fits them alone):
      // the desk's to move.
      const bars = (await (await fetch(`${url}/api/bars?symbol=AIR&period=15m`)).json()) as { low: number }[];
      const floor = Math.min(...bars.slice(-40).map((bar) => bar.low));
      const [entry, stop] = [floor + 0.6, floor + 0.3].map((price) => Number(price.toFixed(2))) as [number, number];
      const order = { clientOrderId: crypto.randomUUID(), mode: 'paper', symbol: 'AIR', side: 'LONG', orderType: 'LMT', entry, stop, target: entry + 5, qty: 5, decision: { thesis: 'Rebond sur support' }, acknowledgedBreaches: ['POSITION_PCT', 'TRADE_RISK_PCT', 'DAY_LOSS_PCT', 'TRADES_PER_DAY', 'MARGIN_CUSHION_PCT'] };
      const placed = await fetch(`${url}/api/orders`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(order) });
      expect(placed.status, await placed.text()).toBe(200);
      await fetch(`${url}/api/watchlists`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Liste principale' }) });
      await open();
      await page.getByRole('button', { name: /Changer de valeur/ }).click();
      await page.getByRole('combobox', { name: 'Ticker, nom ou ISIN de la valeur' }).fill('AIR');
      await page.getByRole('option', { name: /^AIR\b/ }).click();
      await page.getByRole('button', { name: /^Valeur : AIR/ }).waitFor();
      // Moved, not sent: typed in the ticket without applying it, as a drag on the line would leave it.
      await page.getByRole('button', { name: 'Achat', exact: true }).click();
      const stopField = page.getByLabel('Prix stop');
      const moved = (stop + 0.1).toFixed(2).replace('.', ',');
      await stopField.fill(moved);
      await page.mouse.move(5, 5);
      await page.waitForTimeout(SETTLE_MS);
      const [prices] = await panes();
      // The desk's stop, the lowest line within the candles: the one placed outside the desk sits far under them, at 140.
      const stopRow = await rowOf(prices!, 'critical', prices!.left + prices!.width / 2, true);
      expect(stopRow).not.toBeNull();
      const confirm = await columnOf(prices!, 'good', stopRow!);
      expect(confirm).not.toBeNull();
      await page.mouse.click(confirm! - 3, stopRow!);
      await page.getByText('Ordre déplacé chez IBKR.').waitFor();
      await expect.poll(() => stopField.inputValue()).toBe(moved);

      // A double click on the desk's stop opens its price and quantity; a part of the position says what it leaves.
      await dblclickLine(prices!, 'critical', prices!.left + prices!.width / 2, { fromBottom: true });
      const edit = page.getByRole('dialog', { name: "Modifier l'ordre" });
      await edit.getByLabel('Actions').fill('3');
      await edit.getByText('Ce stop ne protégera que 3 des 30 actions.').waitFor();
      await edit.getByRole('button', { name: 'Appliquer chez IBKR' }).click();
      await page.getByText('Stop de AIR modifié chez IBKR.').waitFor();
      // Cancelled from the same window, whatever it leaves: the desk refuses no cancel.
      await dblclickLine(prices!, 'critical', prices!.left + prices!.width / 2, { fromBottom: true });
      await edit.getByRole('button', { name: "Supprimer l'ordre" }).click();
      const cancelAsked = page.getByRole('dialog', { name: "Supprimer l'ordre" });
      await cancelAsked.getByText('Supprimer le stop AIR ?').waitFor();
      await cancelAsked.getByRole('button', { name: "Supprimer l'ordre" }).click();
      await page.getByText('Ordre supprimé chez IBKR.').waitFor();

      // The short of 30 AIR held, its cross at the end of its line, past its loss: asked, then refused, its stop having
      // been placed outside the desk.
      // Its cost, 149,80, lies under the quarter-hours' candles, which the price axis fits: the hours' take it in.
      await page.getByRole('radiogroup', { name: 'Unité de temps' }).getByRole('radio', { name: '1 heure' }).click();
      await page.mouse.move(5, 5);
      await page.waitForTimeout(SETTLE_MS);
      const positionRow = await rowOf(prices!, 'ink-2', prices!.left + 4);
      expect(positionRow).not.toBeNull();
      const cross = await columnOf(prices!, 'critical', positionRow!);
      expect(cross).not.toBeNull();
      await page.mouse.click(cross! - 3, positionRow!);
      const asked = page.getByRole('dialog', { name: 'Clôturer la position' });
      await asked.getByText('Vendre 30 actions au marché, sur le compte démo', { exact: false }).waitFor();
      await asked.getByRole('button', { name: 'Clôturer au marché' }).click();
      await page.getByText('passés hors du poste', { exact: false }).waitFor();
    });

    it('merges two desk stops of a stock, one dropped on the other, into one after asking', async () => {
      const bars = (await (await fetch(`${url}/api/bars?symbol=AIR&period=15m`)).json()) as { low: number }[];
      const floor = Math.min(...bars.slice(-40).map((bar) => bar.low));
      const at = (offset: number) => Number((floor + offset).toFixed(2));
      const bracket = (entry: number, stop: number) => ({ clientOrderId: crypto.randomUUID(), mode: 'paper', symbol: 'AIR', side: 'LONG', orderType: 'LMT', entry, stop, target: entry + 5, qty: 5, decision: { thesis: 'Rebond sur support' }, acknowledgedBreaches: ['POSITION_PCT', 'TRADE_RISK_PCT', 'DAY_LOSS_PCT', 'TRADES_PER_DAY', 'MARGIN_CUSHION_PCT'] });
      for (const order of [bracket(at(1), at(0.2)), bracket(at(1.2), at(0.7))]) {
        const placed = await fetch(`${url}/api/orders`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(order) });
        expect(placed.status, await placed.text()).toBe(200);
      }
      await fetch(`${url}/api/watchlists`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Liste principale' }) });
      await open();
      await page.getByRole('button', { name: /Changer de valeur/ }).click();
      await page.getByRole('combobox', { name: 'Ticker, nom ou ISIN de la valeur' }).fill('AIR');
      await page.getByRole('option', { name: /^AIR\b/ }).click();
      await page.getByRole('button', { name: /^Valeur : AIR/ }).waitFor();
      await page.mouse.move(5, 5);
      await page.waitForTimeout(SETTLE_MS);
      const [prices] = await panes();
      const x = prices!.left + prices!.width / 2;
      const low = await rowOf(prices!, 'critical', x, true);
      expect(low).not.toBeNull();
      const high = await rowOf(prices!, 'critical', x, true, low! - 4);
      expect(high).not.toBeNull();
      await page.mouse.move(x, low!);
      await page.mouse.down();
      await page.mouse.move(x, high!, { steps: 10 });
      await page.mouse.up();
      const asked = page.getByRole('dialog', { name: 'Fusionner les ordres' });
      await asked.getByText('Fusionner en un stop de 10 ?').waitFor();
      await asked.getByRole('button', { name: 'Fusionner' }).click();
      await page.getByText('Ordres fusionnés : 10 actions.').waitFor();
    });

    it('finds a followed stock by its ISIN', async () => {
      await open();
      await page.getByRole('button', { name: /Changer de valeur/ }).click();
      await page.getByRole('combobox', { name: 'Ticker, nom ou ISIN de la valeur' }).fill('NL0000235190');
      await page.getByRole('option', { name: /^AIR\b/ }).waitFor();
      expect(await page.getByRole('option').count()).toBe(1);
    });

    it('finds a cash index by its ticker, charts it and keeps its ticket closed to orders', async () => {
      await fetch(`${url}/api/watchlists`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Liste principale' }) });
      await open();
      await page.getByRole('button', { name: /Changer de valeur/ }).click();
      await page.getByRole('combobox', { name: 'Ticker, nom ou ISIN de la valeur' }).fill('spx');
      await page.getByRole('option', { name: /SPX\.IND/ }).click();
      await page.getByRole('button', { name: /^Valeur : SPX\.IND/ }).waitFor();
      await page.getByRole('button', { name: 'Achat', exact: true }).click();
      await page.getByText('SPX.IND est un indice', { exact: false }).waitFor();
      expect(await page.getByRole('button', { name: /^Acheter / }).isDisabled()).toBe(true);
      const [prices] = await panes();
      expect(await pixels(prices!, 'candle-up')).toBeGreaterThan(0);
    });

    it('finds an index by its name, charts its continuous future and keeps its ticket closed to orders', async () => {
      // A stock found by the search joins the list on screen: the engine under test starts without one.
      await fetch(`${url}/api/watchlists`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Liste principale' }) });
      await open();
      await page.getByRole('button', { name: /Changer de valeur/ }).click();
      await page.getByRole('combobox', { name: 'Ticker, nom ou ISIN de la valeur' }).fill('nasdaq');
      await page.getByRole('option', { name: /NQ1!/ }).click();
      await page.getByRole('button', { name: /^Valeur : NQ1!/ }).waitFor();
      // Its order's window says so, its send button stays shut.
      await page.getByRole('button', { name: 'Achat', exact: true }).click();
      await page.getByText('NQ1! est un future continu', { exact: false }).waitFor();
      expect(await page.getByRole('button', { name: /^Acheter / }).isDisabled()).toBe(true);
      const [prices] = await panes();
      expect(await pixels(prices!, 'candle-up')).toBeGreaterThan(0);
    });

    it("opens the next report's details from the top bar: its date, the EPS expected, the last reports", async () => {
      const dir = mkdtempSync(join(tmpdir(), 'company-'));
      const company = {
        name: 'Airbus SE', sector: 'Industrials', industry: 'Aerospace & Defense', country: 'NL', employees: null, website: null,
        earnings: [{ date: dayFromToday(-90), epsActual: 1.41, epsEstimate: 1.2 }, { date: dayFromToday(5), epsActual: null, epsEstimate: 3.01 }],
        dividends: [], splits: [],
      };
      await restart({ company: createCompanyStore(dir, 'k', { fetch: async () => company }) });
      await open();
      await pickStock('AIR');
      await page.getByRole('button', { name: /^Résultats dans 5 jours/ }).click();
      await page.getByText('BPA attendu 3,01').waitFor();
      await page.getByText('Industrials · Aerospace & Defense · NL').waitFor();
      await page.getByText('attendu 1,20').waitFor();
      rmSync(dir, { recursive: true, force: true });
    });
    it("asks the engine for a stock's fundamentals once the FCF yield is on its chart", async () => {
      const dir = mkdtempSync(join(tmpdir(), 'fundamentals-'));
      const statements = {
        currency: 'EUR',
        quarters: ['2025-03-31', '2025-06-30', '2025-09-30', '2025-12-31'].map((period) => ({ period, revenue: 1000, eps: 1, ebit: 150, amortization: 50, fcf: 100, netDebt: 1000, shares: 100 })),
        closes: [{ time: Date.parse('2025-12-31T16:00:00Z'), close: 50 }],
      };
      await restart({ fundamentals: createFundamentalsStore(dir, 'k', { fetch: async () => statements }) });
      const asked = page.waitForResponse((response) => response.url().includes('/api/fundamentals?symbol=AIR') && response.status() === 200);
      await page.addInitScript(() => localStorage.setItem('flight-desk:layout', JSON.stringify({ symbol: 'AIR' })));
      await open([setting('FCFY', [], ['series-4'])]);
      expect(await (await asked).json()).toMatchObject({ currency: 'EUR', chartPriced: true });
      rmSync(dir, { recursive: true, force: true });
    });
  });
});
