/// <reference lib="dom" />
import { existsSync, mkdirSync } from 'node:fs';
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
import { ScriptedBroker } from './test-fixtures.ts';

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
const NOTE = 'Paper account: your real position does not change.';
const CUT = 'You are on the paper account. Your real positions and orders are at IBKR, not shown here.';

describe.skipIf(!RUN)('the live account cut off from IBKR, in the browser', { timeout: 60_000 }, () => {
  let browser: Browser;
  let context: BrowserContext;
  let page: Page;
  let stop: () => Promise<void> = async () => undefined;

  const shot = async (name: string) => {
    if (!SHOTS) return;
    mkdirSync(SHOTS, { recursive: true });
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(SHOTS, `paper-fallback-${name}.png`) });
  };

  const serve = async ({ up = true, failures = 0 } = {}) => {
    // IBKR's side: the link of each account, and the sessions the desk closed.
    const ibkr = { live: up, paper: true, sim: false };
    const closed: AccountChoice[] = [];
    const brokers = { live: new ScriptedBroker({ now: Date.now, failures }), paper: new ScriptedBroker({ now: Date.now }) };
    // A real account apart from the paper one: three times its capital. SAN held with no order on it, for an exit to leave.
    for (const mode of ['live', 'paper'] as const) {
      const account = brokers[mode].account.bind(brokers[mode]);
      brokers[mode].account = () => {
        const told = account();
        return { ...told, mode, connected: ibkr[mode], orders: told.orders.filter((order) => order.symbol !== 'SAN' || order.ownedByDesk), ...(mode === 'live' ? { nav: 144_750 } : {}) };
      };
    }
    const databases = { live: openDatabase(':memory:'), paper: openDatabase(':memory:') };
    const lists = openDatabase(':memory:');
    let now = Date.now();
    let port = 0;
    const session = createAccountSession<{ mode: 'live' | 'paper' }>({
      prepare: async (mode) => {
        if (mode === 'sim') throw new Error('The Simulation needs free Alpaca keys.');
        if (!ibkr[mode]) throw mode === 'live' ? new NeedsLogin('Live account not connected: pick it to log in to IBKR.') : new Error('IB Gateway is not answering.');
        return { mode };
      },
      start: async ({ mode }) => {
        const app = buildServer({
          ...createDesk(databases[mode], brokers[mode], Date.now, { lists }),
          accountSwitch: { switchTo: (asked, stay) => session.switchTo(asked, stay), askLive: (window) => session.askLive(window), giveUpLive: (window) => session.giveUpLive(window), loginState: async () => ({ step: null, mark: '' }), logout: () => session.logout(), state: () => session.state() },
          liveOutage: { state: () => session.outage(), watch: (watcher) => session.onOutage(watcher) },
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
      liveAnswers: async () => ibkr.live,
      now: () => now,
      remember: () => undefined,
      swapDelayMs: 50,
      answerWithinMs: 2000,
      chosenWithinMs: 2000,
      log: () => undefined,
    });
    stop = () => session.close();
    await session.open('live');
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
  afterAll(() => browser?.close());
  afterEach(async () => {
    await context?.close();
    await stop();
  });

  it('says when the paper account opens, opens it with the trade tool’s levels, says so on every view, and goes back to live on a click', async () => {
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
    await page.getByText(/^Prices frozen, no order can be sent\. Paper account opens at 16:3\d\.$/).waitFor();
    await shot('01-before');
    desk.fiveMinutes();

    const told = banner('Live account disconnected');
    await told.waitFor();
    expect(await told.innerText()).toContain(CUT);
    expect([await lamp(), await account().innerText(), await redLine()]).toEqual(['amber', expect.stringMatching(/paper account/i), 0]);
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
      expect(await told.getByRole('button').allInnerTexts(), view).toEqual(['Reconnect the live account', 'Stay on paper']);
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
    expect(await back.innerText()).toContain('You are still on the paper account.');
    expect([await lamp(), await redLine()]).toEqual(['amber', 0]);
    await shot('04-back');
    await back.getByRole('button', { name: 'Back to live' }).click();
    await expect.poll(redLine).toBe(1);
    await back.waitFor({ state: 'detached' });
    expect([await lamp(), desk.session.mode()]).toEqual(['red', 'live']);
  });

  it('sends nothing without the summary while the paper account stands in, an exit included, and never to the live one', async () => {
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
    await banner('IBKR disconnected').getByRole('button', { name: 'Reconnect the paper account' }).click();
    await expect.poll(() => desk.closed).toEqual(['paper']);
    await expect.poll(async () => [await lamp(), await account().innerText()], { timeout: STEP_TIMEOUT_MS }).toEqual(['amber', expect.stringMatching(/paper account/i)]);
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

  it('fits a phone, large or small: its line under the bar, fingers’ buttons, an exit by its summary, and « Stay on paper » takes it off', async () => {
    for (const [name, device] of [['390', devices['iPhone 14']], ['360', SMALL_PHONE]] as const) {
      const desk = await serve();
      await open(desk.url, device);
      desk.cut();
      await page.getByText(/Paper account opens at 16:3\d\.$/).waitFor();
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
      await back.getByRole('button', { name: 'Stay on paper' }).tap();
      await back.waitFor({ state: 'detached' });
      await expect.poll(() => desk.closed).toEqual(['live']);
      await expect.poll(lamp).toBe('green');
      expect(desk.session.mode()).toBe('paper');
      await context.close();
      await desk.session.close();
    }
  });
});
