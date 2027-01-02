/// <reference lib="dom" />
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { connect, createServer, type AddressInfo, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type BrowserContext, type BrowserContextOptions, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { AccountChoice } from '../../shared/schemas.ts';
import { MINUTE_MS } from '../../shared/time.ts';
import { createAccountSession, NeedsLogin } from './account-session.ts';
import { TRADER_BROWSER, mantraRead } from './browser-fixtures.ts';
import { openDatabase } from './db/database.ts';
import { createDesk } from './desk.ts';
import { buildServer } from './server.ts';
import { createDataKeys } from './settings/data-keys.ts';
import { ScriptedBroker, simulationOn } from './test-fixtures.ts';

// The live account cut off from IBKR, in a real browser: the engine's own session, its two accounts on the tests' broker,
// the link cut and mended by the test, the time moved by hand. Run with `npm run test:e2e`; E2E_SHOTS=<folder> keeps
// the screenshots.
const RUN = process.env.E2E_TESTS === '1';
const WEB_ROOT = fileURLToPath(new URL('../../dist/web', import.meta.url));
const SHOTS = process.env.E2E_SHOTS;
const DESKTOP = { viewport: { width: 1440, height: 900 } };
const SMALL_PHONE = { ...devices['iPhone 14'], viewport: { width: 360, height: 640 } };
const STEP_TIMEOUT_MS = 10_000;
// The summary ignores a confirmation this soon after it opens: longer with real money (OrderRecap.tsx).
const CONFIRM_DELAY_MS = 700;
const NOTE = 'Demo account: your real position does not change.';
const CUT = 'You are on the demo account. Your real positions and orders are at IBKR, not shown here.';
const BOTH_CUT = 'You are on the Simulation: US stocks only, prices 15 min late. Your real positions and orders are at IBKR, not shown here.';

describe.skipIf(!RUN)('the live account cut off from IBKR, in the browser', { timeout: 60_000 }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'paper-fallback-'));
  let browser: Browser;
  let context: BrowserContext;
  let page: Page;
  let stop: () => Promise<void> = async () => undefined;
  // The other devices' browsers, in the tests that have some.
  const others: BrowserContext[] = [];
  const proxies: Server[] = [];

  const shot = async (name: string) => {
    if (!SHOTS) return;
    mkdirSync(SHOTS, { recursive: true });
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(SHOTS, `paper-fallback-${name}.png`) });
  };

  const serve = async ({ up = true, failures = 0, first = 'live', sim = first !== 'live' }: { up?: boolean; failures?: number; first?: AccountChoice; sim?: boolean } = {}) => {
    // IBKR's side: the link of each account, and the sessions the desk closed. `sim`: the Simulation opens, its keys given.
    const ibkr = { live: up, paper: true, sim };
    const keys = createDataKeys(join(dir, crypto.randomUUID()), { alpaca: ibkr.sim ? { key: 'key', secret: 'secret' } : null, eulerpool: null });
    const closed: AccountChoice[] = [];
    const databases = { live: openDatabase(':memory:'), paper: openDatabase(':memory:'), sim: openDatabase(':memory:') };
    const brokers = { live: new ScriptedBroker({ now: Date.now, failures }), paper: new ScriptedBroker({ now: Date.now }), sim: (await simulationOn(databases.sim)).broker };
    // A real account apart from the paper one: three times its capital. SAN held with no order on it, for an exit to leave.
    for (const mode of ['live', 'paper'] as const) {
      const account = brokers[mode].account.bind(brokers[mode]);
      brokers[mode].account = () => {
        const told = account();
        return { ...told, mode, connected: ibkr[mode], orders: told.orders.filter((order) => order.symbol !== 'SAN' || order.ownedByDesk), ...(mode === 'live' ? { nav: 144_750 } : {}) };
      };
    }
    const lists = openDatabase(':memory:');
    let now = Date.now();
    let port = 0;
    const session = createAccountSession<{ mode: AccountChoice }>({
      prepare: async (mode) => {
        if (mode === 'sim' && !ibkr.sim) throw new Error('The Simulation needs free Alpaca keys.');
        if (!ibkr[mode]) throw mode === 'live' ? new NeedsLogin('Live account not connected: pick it to log in to IBKR.') : new Error('IB Gateway is not answering.');
        return { mode };
      },
      start: async ({ mode }) => {
        const app = buildServer({
          ...createDesk(databases[mode], brokers[mode], Date.now, { lists }),
          accountSwitch: { switchTo: (asked, stay) => session.switchTo(asked, stay), askLive: (window) => session.askLive(window), giveUpLive: (window) => session.giveUpLive(window), loginState: async () => ({ step: null, mark: '' }), logout: () => session.logout(), state: () => session.state() },
          liveOutage: { state: () => session.outage(), watch: (watcher) => session.onOutage(watcher) },
          dataSources: { keys, remakeNews: () => undefined },
          allowedHosts: new Set(['127.0.0.1']),
          logger: false,
          webRoot: WEB_ROOT,
        });
        port = Number(new URL(await app.listen({ host: '127.0.0.1', port })).port);
        // The server answers, as the engine's does, a moment before the account is done starting (main.ts).
        await new Promise((resolve) => setTimeout(resolve, 1000));
        return { mode, stop: () => app.close(), dropBroker: () => undefined, connected: () => ibkr[mode] };
      },
      idle: async () => Promise.reject(new Error('No account opened.')),
      discard: () => undefined,
      connected: ({ mode }) => ibkr[mode],
      // The gateway started again: the paper one logs in by itself, the live one waits for the trader.
      closeSession: async (mode) => {
        closed.push(mode);
        if (mode === 'paper') ibkr.paper = true;
      },
      ibkrAnswers: async (mode) => ibkr[mode],
      checkSimulation: async () => {
        if (!ibkr.sim) throw new Error('The Simulation needs free Alpaca keys.');
      },
      now: () => now,
      remember: () => undefined,
      swapDelayMs: 50,
      answerWithinMs: 2000,
      chosenWithinMs: 2000,
      log: () => undefined,
    });
    stop = () => session.close();
    await session.open(first);
    // The engine's own look at the link (main.ts), as much later.
    const later = (ms: number) => {
      now += ms;
      session.watchLive();
    };
    return {
      url: `http://127.0.0.1:${port}`, ibkr, brokers, closed, later, session,
      cut: () => {
        ibkr.live = false;
        later(5000);
      },
      fiveMinutes: () => later(5 * MINUTE_MS),
      back: () => {
        ibkr.live = true;
        later(MINUTE_MS);
      },
    };
  };
  const open = async (url: string, device: BrowserContextOptions = DESKTOP) => {
    context = await browser.newContext({ ...device, ...TRADER_BROWSER });
    page = await context.newPage();
    page.setDefaultTimeout(STEP_TIMEOUT_MS);
    await mantraRead(page);
    await page.goto(url);
    await account().waitFor();
  };
  const account = () => page.getByRole('button', { name: /^Switch account/ });
  const lamp = () => account().locator('[data-lamp]').getAttribute('data-lamp');
  const redLine = () => page.locator('span.bg-critical.fixed').count();
  const banner = (title: string) => page.getByRole('alert').filter({ hasText: title });
  const ticket = () => page.getByRole('dialog', { name: 'Order', exact: true });
  const recap = () => page.getByRole('dialog', { name: 'Order confirmation' });
  const pickStock = async (symbol: string) => {
    await page.getByRole('button', { name: /^Symbol: / }).click();
    await page.getByRole('combobox', { name: 'Ticker, name or ISIN of the symbol' }).fill(symbol);
    await page.getByRole('option', { name: new RegExp(`^${symbol}\\b`) }).click();
    await page.getByRole('button', { name: new RegExp(`^Symbol: ${symbol},`) }).waitFor();
  };
  // The 30 SAN held short, with no order on them, bought back at a limit under their price: ready to leave.
  const prepareExit = async () => {
    await pickStock('SAN');
    await page.getByRole('button', { name: 'Buy', exact: true }).click();
    await ticket().getByRole('radio', { name: 'Limit', exact: true }).click();
    await ticket().getByLabel('Price', { exact: true }).fill('85');
    return ticket().getByRole('button', { name: /^Buy 30 SAN .*85/ });
  };

  beforeAll(async () => {
    if (!existsSync(`${WEB_ROOT}/index.html`)) throw new Error(`No page on ${WEB_ROOT}: run npm run build.`);
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser?.close();
    rmSync(dir, { recursive: true, force: true });
  });
  afterEach(async () => {
    await context?.close();
    for (const other of others.splice(0)) await other.close();
    for (const proxy of proxies.splice(0)) proxy.close();
    await stop();
  });

  it('says when the demo account opens, opens it with the trade tool’s levels, says so on every view, and goes back to live on a click', async () => {
    const desk = await serve();
    await open(desk.url);
    expect([await lamp(), await redLine()]).toEqual(['red', 1]);
    await page.getByRole('button', { name: 'Buy', exact: true }).click();
    await ticket().getByLabel('Order with stop and target').check();
    const levels = () => Promise.all(['Stop', 'Target'].map((name) => ticket().getByRole('textbox', { name, exact: true }).inputValue()));
    const shares = async () => Number((await ticket().getByLabel('Quantity').inputValue()).replace(/\D/g, ''));
    const stopField = ticket().getByRole('textbox', { name: 'Stop', exact: true });
    await expect.poll(async () => await stopField.inputValue()).not.toBe('');
    const before = { levels: await levels(), shares: await shares() };

    desk.cut();
    await page.getByText(/^Prices frozen, no order can be sent\. Demo account opens at 16:3\d\.$/).waitFor();
    await shot('01-before');
    desk.fiveMinutes();

    const told = banner('Live account disconnected');
    await told.waitFor();
    expect(await told.innerText()).toContain(CUT);
    expect([await lamp(), await account().innerText(), await redLine()]).toEqual(['amber', expect.stringMatching(/demo account/i), 0]);
    expect(desk.closed).toEqual([]);
    await shot('02-after');
    // The plan kept as it was, its size taken again from the paper account's capital, a third of the live one's.
    await page.getByRole('button', { name: 'Buy', exact: true }).click();
    await ticket().waitFor();
    await expect.poll(levels).toEqual(before.levels);
    await expect.poll(shares).toBeLessThan(before.shares / 2);
    await ticket().getByRole('button', { name: 'Close the order' }).click();

    // On every view, on a line of its own, over nothing, with no way to hide it.
    for (const view of ['Trades', 'Performance', 'Journal', 'Rules', 'Chart']) {
      await page.getByRole('radio', { name: view, exact: true }).first().click();
      const [line, bar] = [(await told.boundingBox())!, (await page.getByRole('banner').first().boundingBox())!];
      expect(line.y + line.height, view).toBeLessThanOrEqual(bar.y + bar.height);
      expect(await told.getByRole('button').allInnerTexts(), view).toEqual(['Reconnect the live account', 'Stay on demo']);
      if (view === 'Trades') await shot('03-trades');
    }

    // Reconnected while still cut: the live gateway's session closes first, as from the caution of a cut link, and its
    // login window opens; closed, the desk is where it was.
    await told.getByRole('button', { name: 'Reconnect the live account' }).click();
    const login = page.getByRole('dialog', { name: 'Live account login' });
    await login.waitFor();
    expect(desk.closed).toEqual(['live']);
    await login.getByRole('button', { name: 'Cancel' }).click();
    await told.waitFor();

    desk.back();
    const back = banner('Live account is back');
    await back.waitFor();
    expect(await back.innerText()).toContain('You are still on the demo account.');
    expect([await lamp(), await redLine()]).toEqual(['amber', 0]);
    await shot('04-back');
    await back.getByRole('button', { name: 'Back to live' }).click();
    await expect.poll(redLine).toBe(1);
    await back.waitFor({ state: 'detached' });
    expect([await lamp(), desk.session.mode()]).toEqual(['red', 'live']);
  });

  it('sends nothing without the summary while the demo account stands in, an exit included, and never to the live one', async () => {
    const desk = await serve({ up: false });
    // The engine started with the live account closed: the same banner from the first page.
    await open(desk.url);
    await banner('Live account disconnected').waitFor();
    await (await prepareExit()).click();
    await recap().getByText(NOTE).waitFor();
    await shot('05-exit');
    expect(desk.brokers.paper.calls).toEqual([]);
    await page.waitForTimeout(CONFIRM_DELAY_MS);
    await recap().getByRole('button', { name: 'Confirm and send' }).click();
    await expect.poll(() => desk.brokers.paper.calls.length).toBe(1);
    expect(desk.brokers.live.calls).toEqual([]);

    // The position closed from its line on the chart: asked as ever, with the same words.
    await pickStock('AAPL');
    const closing = page.getByRole('dialog', { name: 'Close position' });
    // Its button is drawn on the chart: the filled red tags of its right side, tried in turn.
    const tags = () =>
      page.evaluate(() => {
        const raw = getComputedStyle(document.documentElement).getPropertyValue('--color-critical').trim();
        const want = [1, 3, 5].map((i) => Number.parseInt(raw.slice(i, i + 2), 16));
        const found: { x: number; y: number }[] = [];
        for (const canvas of document.querySelectorAll('main canvas') as NodeListOf<HTMLCanvasElement>) {
          const box = canvas.getBoundingClientRect();
          const scale = canvas.width / box.width;
          const { data, width, height } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height);
          for (let y = 0; y < height; y += 4) {
            let run = 0;
            for (let x = width - 1; x >= 0; x--) {
              const at = (y * width + x) * 4;
              const red = data[at + 3]! > 200 && want.every((value, i) => Math.abs(data[at + i]! - value) < 12);
              if (red) run++;
              else if (run >= 4 * scale) {
                found.push({ x: box.left + (x + 1 + run / 2) / scale, y: box.top + y / scale });
                break;
              } else run = 0;
            }
          }
        }
        return found;
      });
    await expect.poll(async () => {
      for (const { x, y } of await tags()) {
        await page.mouse.click(x, y);
        if (await closing.isVisible()) return true;
      }
      return false;
    }).toBe(true);
    await closing.getByText(NOTE).waitFor();
    await shot('06-close');

    // The paper account cut off too, then reconnected from its own caution: it still stands in, the live session left alone.
    // The tests' broker tells no change of its link by itself: read again with the page.
    desk.ibkr.paper = false;
    await page.reload();
    await banner('IBKR disconnected').getByRole('button', { name: 'Reconnect the demo account' }).click();
    await expect.poll(() => desk.closed).toEqual(['paper']);
    await expect.poll(async () => [await lamp(), await account().innerText()], { timeout: STEP_TIMEOUT_MS }).toEqual(['amber', expect.stringMatching(/demo account/i)]);
    await banner('Live account disconnected').waitFor();
    expect([desk.session.outage(), desk.closed]).toEqual([{ standIn: 'cut' }, ['paper']]);
  });

  it('holds an order of unknown fate sent to the live account: never sent again on the paper one, nothing else leaves before it', async () => {
    const desk = await serve({ failures: 1 });
    await open(desk.url);
    // An exit leaves the live account at the click, as ever; its answer is lost.
    await (await prepareExit()).click();
    await ticket().getByRole('button', { name: 'Resend the same order' }).waitFor();
    expect(desk.brokers.live.calls).toHaveLength(1);
    desk.cut();
    desk.fiveMinutes();
    await banner('Live account disconnected').waitFor();
    const resend = ticket().getByRole('button', { name: 'Resend the same order' });
    await resend.waitFor();
    expect(await resend.isDisabled()).toBe(true);
    await ticket().getByText(/was prepared on the live account and will not be sent from this one/).waitFor();
    expect(await ticket().getByRole('button', { name: /^(Buy|Sell) \d/ }).count()).toBe(0);
    await shot('07-unknown');
    desk.back();
    await banner('Live account is back').getByRole('button', { name: 'Back to live' }).click();
    await expect.poll(redLine).toBe(1);
    await expect.poll(() => resend.isEnabled()).toBe(true);
    await resend.click();
    await expect.poll(() => desk.brokers.live.calls.length).toBe(2);
    expect(new Set(desk.brokers.live.calls).size).toBe(1);
    expect(desk.brokers.paper.calls).toEqual([]);
  });

  // 1 Jan. 2027: the Simulation's orders carried `paper`, as the demo account's. One whose answer was lost left a second
  // time on the other account, the page then holding its fate for known.
  const heldOn = async (from: 'sim' | 'paper', to: readonly AccountChoice[], alone: boolean) => {
    const desk = await serve({ first: from });
    const NAMES = { paper: 'demo account', live: 'live account', sim: 'simulation' };
    const pick = async (mode: AccountChoice) => {
      await account().click();
      await page.getByRole('menuitemradio', { name: new RegExp(NAMES[mode], 'i') }).click();
      await expect.poll(() => desk.session.mode()).toBe(mode);
      await expect.poll(async () => await account().innerText()).toMatch(new RegExp(NAMES[mode], 'i'));
    };
    // A bracket by its stop: at the last price, its entry may have filled already.
    const orders = (mode: AccountChoice) => desk.brokers[mode].account().orders.filter((order) => order.symbol === 'NVDA' && order.ownedByDesk && order.role === (alone ? 'entry' : 'stop')).length;
    await open(desk.url);
    await pickStock('NVDA');
    await page.getByRole('button', { name: 'Buy', exact: true }).click();
    if (!alone) await ticket().getByLabel('Order with stop and target').check();
    await ticket().getByRole('radio', { name: 'Limit', exact: true }).click();
    if (alone) {
      await ticket().getByLabel('Price', { exact: true }).fill('100');
      await ticket().getByRole('textbox', { name: 'Shares' }).fill('3');
    }
    // The broker takes the order; the page never hears of it.
    await page.route('**/api/orders', async (route) => {
      await route.fetch();
      await route.abort('connectionreset');
    }, { times: 1 });
    await ticket().getByRole('button', { name: /^Buy \d+ NVDA/ }).click();
    await recap().waitFor();
    await page.waitForTimeout(CONFIRM_DELAY_MS);
    await recap().getByRole('button', { name: 'Confirm and send' }).click();
    const resend = ticket().getByRole('button', { name: 'Resend the same order' });
    await resend.waitFor();
    expect(await resend.isEnabled()).toBe(true);
    expect(orders(from)).toBe(1);

    for (const other of to) {
      await pick(other);
      await resend.waitFor();
      await shot(`13-${from}-order-on-${other}`);
      expect(await resend.isDisabled()).toBe(true);
      await ticket().getByText(`This order was prepared on the ${NAMES[from]} and will not be sent from this one. Switch back to the ${NAMES[from]} to resend it`).waitFor();
      expect(await ticket().getByRole('button', { name: /^(Buy|Sell) \d/ }).count()).toBe(0);
      expect(desk.brokers[other].calls).toEqual([]);
    }

    await pick(from);
    await expect.poll(() => resend.isEnabled()).toBe(true);
    await resend.click();
    await resend.waitFor({ state: 'detached' });
    await shot(`14-${from}-order-found`);
    expect([orders(from), new Set(desk.brokers[from].calls).size]).toEqual([1, 1]);
    for (const other of to) expect(desk.brokers[other].calls).toEqual([]);
  };

  it('holds an order of the Simulation whose answer was lost: never sent again on the demo account nor the live one, found in the Simulation', () => heldOn('sim', ['paper', 'live'], false));

  it('holds an order of the demo account whose answer was lost: never sent again in the Simulation, found on the demo account', () => heldOn('paper', ['sim'], true));

  it('holds an order of the Simulation on a phone too, large or small, its two buttons in reach', async () => {
    for (const [name, device] of [['390', devices['iPhone 14']], ['360', SMALL_PHONE]] as const) {
      const desk = await serve({ first: 'paper' });
      await open(desk.url, device);
      const order = { kind: 'simple', clientOrderId: crypto.randomUUID(), mode: 'sim', symbol: 'NVDA', action: 'BUY', orderType: 'LMT', price: 100, qty: 3 };
      await page.evaluate((kept) => localStorage.setItem('flight-desk.pending-order', kept), JSON.stringify(order));
      await page.reload();
      const [resend, abandon] = ['Resend the same order', 'Abandon this order'].map((button) => ticket().getByRole('button', { name: button }));
      await ticket().getByText(/was prepared on the simulation and will not be sent from this one/).waitFor();
      await shot(`15-phone-${name}-held`);
      expect(await resend!.isDisabled()).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      for (const button of [resend!, abandon!]) {
        const box = (await button.boundingBox())!;
        expect([box.height >= 44, box.y + box.height <= device.viewport.height]).toEqual([true, true]);
      }
      // Given up, it is let go, and nothing was sent.
      await abandon!.tap();
      await resend!.waitFor({ state: 'detached' });
      expect(desk.brokers.paper.calls).toEqual([]);
      await context.close();
      await desk.session.close();
    }
  });

  it('opens the Simulation when the demo account is cut off too, with the trade tool’s levels, says so on every view, and goes back on a click', async () => {
    const desk = await serve({ sim: true });
    await open(desk.url);
    await pickStock('NVDA');
    await page.getByRole('button', { name: 'Buy', exact: true }).click();
    await ticket().getByLabel('Order with stop and target').check();
    const levels = () => Promise.all(['Stop', 'Target'].map((name) => ticket().getByRole('textbox', { name, exact: true }).inputValue()));
    await expect.poll(async () => (await levels())[0]).not.toBe('');
    const before = await levels();
    desk.ibkr.paper = false;
    desk.cut();
    desk.fiveMinutes();

    const told = banner('Live and demo accounts disconnected');
    await told.waitFor();
    expect(await told.innerText()).toContain(BOTH_CUT);
    await expect.poll(async () => await account().innerText()).toMatch(/simulation/i);
    expect([await lamp(), await redLine(), desk.closed]).toEqual(['amber', 0, []]);
    await shot('20-sim-after');
    // The order prepared during the cut: its levels kept, sent by its summary, to the Simulation alone.
    await page.getByRole('button', { name: 'Buy', exact: true }).click();
    await ticket().waitFor();
    await expect.poll(levels).toEqual(before);
    const send = ticket().getByRole('button', { name: /^Buy \d+ NVDA/ });
    await expect.poll(() => send.isEnabled()).toBe(true);
    await send.click();
    await recap().getByText('Simulation: your real position does not change.').waitFor();
    await shot('21-sim-summary');
    await page.waitForTimeout(CONFIRM_DELAY_MS);
    await recap().getByRole('button', { name: 'Confirm and send' }).click();
    await expect.poll(() => desk.brokers.sim.calls.length).toBe(1);
    expect([desk.brokers.live.calls, desk.brokers.paper.calls]).toEqual([[], []]);
    for (const view of ['Trades', 'Performance', 'Journal', 'Rules', 'Chart']) {
      await page.getByRole('radio', { name: view, exact: true }).first().click();
      expect(await told.getByRole('button').allInnerTexts(), view).toEqual(['Reconnect the live account', 'Stay on the simulation']);
    }

    desk.ibkr.paper = true;
    desk.later(MINUTE_MS);
    const back = banner('Demo account is back');
    await back.waitFor();
    expect(await back.getByRole('button').allInnerTexts()).toEqual(['Open the demo account', 'Stay on the simulation']);
    await shot('22-sim-demo-back');
    await back.getByRole('button', { name: 'Open the demo account' }).click();
    // The demo account stands in for the live one again: its own banner, neither session closed.
    await banner('Live account disconnected').waitFor();
    await expect.poll(async () => await account().innerText()).toMatch(/demo account/i);
    expect([desk.session.mode(), desk.session.outage(), desk.closed]).toEqual(['paper', { standIn: 'cut' }, []]);
    desk.back();
    await banner('Live account is back').getByRole('button', { name: 'Back to live' }).click();
    await expect.poll(redLine).toBe(1);
    expect(desk.session.mode()).toBe('live');
  });

  it('opens the Simulation in the place of the demo account standing in, and holds an order of that one whose answer was lost: never sent again there', async () => {
    const desk = await serve({ sim: true, up: false });
    await open(desk.url);
    await banner('Live account disconnected').waitFor();
    await pickStock('NVDA');
    await page.getByRole('button', { name: 'Buy', exact: true }).click();
    await ticket().getByRole('radio', { name: 'Limit', exact: true }).click();
    await ticket().getByLabel('Price', { exact: true }).fill('100');
    await ticket().getByRole('textbox', { name: 'Shares' }).fill('3');
    await page.route('**/api/orders', async (route) => {
      await route.fetch();
      await route.abort('connectionreset');
    }, { times: 1 });
    await ticket().getByRole('button', { name: /^Buy \d+ NVDA/ }).click();
    await recap().waitFor();
    await page.waitForTimeout(CONFIRM_DELAY_MS);
    await recap().getByRole('button', { name: 'Confirm and send' }).click();
    const resend = ticket().getByRole('button', { name: 'Resend the same order' });
    await resend.waitFor();
    expect(desk.brokers.paper.calls).toHaveLength(1);

    desk.ibkr.paper = false;
    desk.later(5000);
    await page.getByText(/Simulation opens at 16:[34]\d\.$/).waitFor();
    await shot('23-demo-cut-too');
    desk.fiveMinutes();
    await banner('Live and demo accounts disconnected').waitFor();
    await resend.waitFor();
    expect(await resend.isDisabled()).toBe(true);
    await ticket().getByText(/was prepared on the demo account and will not be sent from this one/).waitFor();
    expect(await ticket().getByRole('button', { name: /^(Buy|Sell) \d/ }).count()).toBe(0);
    await shot('24-sim-order-held');

    desk.ibkr.paper = true;
    desk.later(MINUTE_MS);
    await banner('Demo account is back').getByRole('button', { name: 'Open the demo account' }).click();
    await expect.poll(() => desk.session.mode()).toBe('paper');
    await expect.poll(() => resend.isEnabled()).toBe(true);
    await resend.click();
    await resend.waitFor({ state: 'detached' });
    expect([new Set(desk.brokers.paper.calls).size, desk.brokers.sim.calls, desk.brokers.live.calls]).toEqual([1, [], []]);
  });

  it('says why no Simulation opens, the desk left where it is, in a caution that fits the window', async () => {
    const desk = await serve();
    await open(desk.url);
    desk.ibkr.paper = false;
    desk.cut();
    desk.fiveMinutes();
    await expect.poll(() => desk.session.outage().noSim).toBeDefined();
    desk.later(5000);
    const told = banner('IBKR disconnected');
    await told.getByText(/Neither the demo account nor the Simulation opened\. The Simulation needs free Alpaca keys\. Next try at 16:[34]\d\.$/).waitFor();
    for (const width of [1440, 1100, 390, 360]) {
      await page.setViewportSize({ width, height: 800 });
      const line = (await told.boundingBox())!;
      expect([line.x >= 0, line.x + line.width <= width, await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)], String(width)).toEqual([true, true, true]);
      await shot(`25-no-sim-${width}`);
    }
    expect([desk.session.mode(), desk.closed]).toEqual(['live', []]);
  });

  it('fits a phone too with the Simulation in place, large or small, and « Stay on the simulation » takes its line off', async () => {
    for (const [name, device] of [['390', devices['iPhone 14']], ['360', SMALL_PHONE]] as const) {
      const desk = await serve({ sim: true });
      await open(desk.url, device);
      desk.ibkr.paper = false;
      desk.cut();
      desk.fiveMinutes();
      for (const [title, step] of [['Live and demo accounts disconnected', 'cut'], ['Demo account is back', 'back']] as const) {
        const told = banner(title);
        await told.waitFor();
        const line = (await told.boundingBox())!;
        expect([line.x >= 0, line.x + line.width <= device.viewport.width, await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)], title).toEqual([true, true, true]);
        for (const button of await told.getByRole('button').all()) expect((await button.boundingBox())!.height, title).toBeGreaterThanOrEqual(44);
        await shot(`26-phone-${name}-sim-${step}`);
        // Looked at again and again, as the engine does: nothing is asked while the Simulation is still opening.
        desk.ibkr.paper = true;
        await expect.poll(() => (desk.later(MINUTE_MS), desk.session.outage().paperBack)).toBe(true);
      }
      await banner('Demo account is back').getByRole('button', { name: 'Stay on the simulation' }).tap();
      await banner('Demo account is back').waitFor({ state: 'detached' });
      await expect.poll(() => desk.closed).toEqual(['live']);
      expect([desk.session.mode(), desk.session.outage()]).toEqual(['sim', {}]);
      await context.close();
      await desk.session.close();
    }
  });

  it('fits a phone, large or small: its line under the bar, fingers’ buttons, an exit by its summary, and « Stay on demo » takes it off', async () => {
    for (const [name, device] of [['390', devices['iPhone 14']], ['360', SMALL_PHONE]] as const) {
      const desk = await serve();
      await open(desk.url, device);
      desk.cut();
      await page.getByText(/Demo account opens at 16:3\d\.$/).waitFor();
      await shot(`08-phone-${name}-before`);
      desk.fiveMinutes();
      const told = banner('Live account disconnected');
      await told.waitFor();
      const fits = async (where: string) => {
        const line = (await told.boundingBox())!;
        expect([line.x >= 0, line.x + line.width <= device.viewport.width, await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)], where).toEqual([true, true, true]);
        for (const button of await told.getByRole('button').all()) expect((await button.boundingBox())!.height, where).toBeGreaterThanOrEqual(44);
      };
      await fits('now');
      await shot(`09-phone-${name}-after`);
      // The chart on the whole screen would cover it: not to be had meanwhile.
      const tabs = page.getByRole('radiogroup', { name: 'View', exact: true });
      await tabs.getByRole('radio', { name: 'Chart' }).tap();
      await page.getByRole('button', { name: 'Reset view' }).or(page.getByRole('button', { name: 'Tools' })).first().waitFor();
      expect(await page.getByRole('button', { name: 'Full screen' }).count()).toBe(0);
      await fits('chart');
      expect(await told.evaluate((each) => { const box = each.getBoundingClientRect(); return each.contains(document.elementFromPoint(box.x + 30, box.y + box.height / 2)); })).toBe(true);
      await shot(`10-phone-${name}-chart`);
      // An exit: a button, where the slide would send it at once; then the summary, whose slide does.
      const exit = await prepareExit();
      await fits('order');
      await shot(`11-phone-${name}-order`);
      await page.locator('[data-read-through]').evaluate((each) => each.scrollTo(0, each.scrollHeight));
      await exit.tap();
      await recap().getByText(NOTE).waitFor();
      await recap().getByRole('slider').waitFor();
      await shot(`11-phone-${name}-summary`);
      expect(desk.brokers.paper.calls).toEqual([]);
      await recap().getByRole('button', { name: 'Back to the ticket' }).tap();
      await ticket().getByRole('button', { name: 'Close the order' }).tap();

      desk.back();
      const back = banner('Live account is back');
      await back.waitFor();
      await shot(`12-phone-${name}-back`);
      await back.getByRole('button', { name: 'Stay on demo' }).tap();
      await back.waitFor({ state: 'detached' });
      await expect.poll(() => desk.closed).toEqual(['live']);
      await expect.poll(lamp).toBe('green');
      expect(desk.session.mode()).toBe('paper');
      await context.close();
      await desk.session.close();
    }
  });

  // The account changed from another device (2 Jan. 2027): the page that shows the one before reaches the new one with
  // nothing, and starts over on it.
  const NAMES = { paper: 'the demo account', live: 'the live account', sim: 'the Simulation' };
  const LAMPS = { paper: 'green', live: 'red', sim: 'green' };
  const elsewhere = async (url: string, mode: AccountChoice) => {
    const other = await browser.newContext({ ...DESKTOP, ...TRADER_BROWSER });
    others.push(other);
    const there = await other.newPage();
    there.setDefaultTimeout(STEP_TIMEOUT_MS);
    await mantraRead(there);
    await there.goto(url);
    return {
      there,
      pick: async () => {
        await there.getByRole('button', { name: /^Switch account/ }).click();
        await there.getByRole('menuitemradio', { name: { paper: /simulated money/, live: /real money/, sim: /US stocks, Alpaca/ }[mode] }).click();
      },
    };
  };
  // A phone asleep or changing networks: the page's stream is dead and nobody tells it, the page looks as it did.
  const deaf = async (url: string) => {
    const { port, hostname } = new URL(url);
    const proxy = createServer((client) => {
      const engine = connect(Number(port), hostname);
      let stream = false;
      client.on('data', (chunk) => {
        if (chunk.toString('latin1').startsWith('GET /api/live')) stream = true;
        engine.write(chunk);
      });
      engine.on('data', (chunk) => client.write(chunk));
      for (const end of ['close', 'error']) engine.on(end, () => stream || client.destroy());
      for (const end of ['close', 'error']) client.on(end, () => engine.destroy());
    });
    proxies.push(proxy);
    await new Promise<void>((resolve) => proxy.listen(0, hostname, resolve));
    return `http://${hostname}:${(proxy.address() as AddressInfo).port}`;
  };
  // The window of a position's close, opened by the button of its line on the chart: a red tag at the right, on canvas.
  const openClosing = async () => {
    const closing = page.getByRole('dialog', { name: 'Close position' });
    const tags = () =>
      page.evaluate(() => {
        const critical = getComputedStyle(document.documentElement).getPropertyValue('--color-critical').trim();
        const want = [1, 3, 5].map((i) => Number.parseInt(critical.slice(i, i + 2), 16));
        const found: { x: number; y: number }[] = [];
        for (const canvas of document.querySelectorAll<HTMLCanvasElement>('main canvas')) {
          const box = canvas.getBoundingClientRect();
          const scale = canvas.width / box.width;
          const { data, width, height } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height);
          for (let y = 0; y < height; y += 4) {
            let run = 0;
            for (let x = width - 1; x >= 0; x--) {
              const at = (y * width + x) * 4;
              if (data[at + 3]! > 200 && want.every((value, i) => Math.abs(data[at + i]! - value) < 12)) run++;
              else if (run >= 4 * scale) {
                found.push({ x: box.left + (x + 1 + run / 2) / scale, y: box.top + y / scale });
                break;
              } else run = 0;
            }
          }
        }
        return found;
      });
    await expect.poll(async () => {
      for (const { x, y } of await tags()) {
        await page.mouse.click(x, y);
        if (await closing.isVisible()) return true;
      }
      return false;
    }, { timeout: STEP_TIMEOUT_MS }).toBe(true);
    return closing;
  };
  const shares = (desk: Awaited<ReturnType<typeof serve>>, mode: 'paper' | 'live') => desk.brokers[mode].account().positions.find((p) => p.symbol === 'SAN')?.qty;

  it.each([['paper', 'live'], ['live', 'paper']] as const)('closes nothing from a page still on %s once another device put the desk on %s: it says so and starts over', async (from, to) => {
    const desk = await serve({ first: from, sim: true });
    await open(await deaf(desk.url));
    const other = await elsewhere(desk.url, to);
    await pickStock('SAN');
    await other.pick();
    await expect.poll(() => desk.session.mode(), { timeout: STEP_TIMEOUT_MS }).toBe(to);
    desk.brokers[to].setPrice('SAN', 90);
    const closing = await openClosing();
    expect(await closing.innerText()).toContain(`on ${NAMES[from]}`);
    await shot(`20-close-${from}-${to}-before`);
    await closing.getByRole('button', { name: 'Close at market' }).click();

    await page.getByRole('status').filter({ hasText: `Nothing was sent: this page was on ${NAMES[from]}, the desk is now on ${NAMES[to]}.` }).waitFor();
    await expect.poll(lamp).toBe(LAMPS[to]);
    expect(await closing.isVisible()).toBe(false);
    await shot(`21-close-${from}-${to}-after`);
    expect([shares(desk, from), shares(desk, to)]).toEqual([-30, -30]);
  });

  it.each([['paper', 'live'], ['live', 'paper'], ['paper', 'sim'], ['sim', 'live']] as const)('starts over, from %s to %s, on the account another device picked: the ticket closed, the trade tool kept and sized again', async (from, to) => {
    const desk = await serve({ first: from, sim: true });
    await open(desk.url);
    const other = await elsewhere(desk.url, to);
    await pickStock('NVDA');
    await page.getByRole('button', { name: 'Buy', exact: true }).click();
    await ticket().getByLabel('Order with stop and target').check();
    const stopLevel = () => ticket().getByRole('textbox', { name: 'Stop', exact: true }).inputValue();
    const quantity = () => ticket().getByLabel('Quantity').inputValue();
    await expect.poll(stopLevel).not.toBe('');
    const before = [await stopLevel(), await quantity()];
    await shot(`22-moved-${from}-${to}-before`);
    await other.pick();

    await page.getByRole('status').filter({ hasText: `This page was on ${NAMES[from]}. The desk is now on ${NAMES[to]}.` }).waitFor();
    await expect.poll(lamp).toBe(LAMPS[to]);
    expect(await ticket().isVisible()).toBe(false);
    await shot(`23-moved-${from}-${to}-after`);
    await page.getByRole('button', { name: 'Buy', exact: true }).click();
    await expect.poll(stopLevel).toBe(before[0]);
    await expect.poll(quantity).not.toBe(before[1]);
    expect(desk.brokers[to].calls).toEqual([]);
    // The device that picked it loaded its page by itself, with nothing to say.
    await expect.poll(() => other.there.getByRole('button', { name: /^Switch account/ }).locator('[data-lamp]').getAttribute('data-lamp')).toBe(LAMPS[to]);
    expect(await other.there.getByText(/^This page was on/).count()).toBe(0);
  });

  it.each([['390', devices['iPhone 14']], ['360', SMALL_PHONE]] as const)('tells a phone %s px wide the same: a cancel refused, then the account changed again under it', async (name, device) => {
    const desk = await serve({ first: 'paper' });
    for (const mode of ['paper', 'live'] as const) await desk.brokers[mode].placeSingle({ symbol: 'NVDA', action: 'BUY', orderType: 'LMT', price: 100, qty: 3, ref: mode } as never);
    const waiting = () => (['paper', 'live'] as const).map((mode) => desk.brokers[mode].account().orders.filter((o) => o.symbol === 'NVDA' && o.ownedByDesk).length);
    expect(waiting()).toEqual([1, 1]);
    await open(await deaf(desk.url), device);
    const other = await elsewhere(desk.url, 'live');
    await other.pick();
    await expect.poll(() => desk.session.mode(), { timeout: STEP_TIMEOUT_MS }).toBe('live');
    await page.getByRole('button', { name: 'Cancel the NVDA order' }).tap();
    await page.getByRole('dialog', { name: 'Cancel order' }).getByRole('button', { name: 'Cancel order' }).tap();
    const fits = async (text: string) => {
      const notice = page.getByRole('status').filter({ hasText: text });
      await notice.waitFor();
      const box = (await notice.boundingBox())!;
      expect([box.x >= 0, box.x + box.width <= device.viewport.width]).toEqual([true, true]);
      await expect.poll(() => notice.evaluate((each) => { const at = each.getBoundingClientRect(); return each.contains(document.elementFromPoint(at.x + at.width / 2, at.y + at.height / 2)); })).toBe(true);
    };
    await fits('Nothing was sent: this page was on the demo account, the desk is now on the live account.');
    await expect.poll(lamp).toBe('red');
    await shot(`24-phone-${name}-refused`);
    expect(waiting()).toEqual([1, 1]);

    await page.goto(desk.url);
    await expect.poll(lamp).toBe('red');
    await (await elsewhere(desk.url, 'sim')).pick();
    await fits('This page was on the live account. The desk is now on the Simulation.');
    await expect.poll(lamp).toBe('green');
    await shot(`25-phone-${name}-moved`);
  });
});
