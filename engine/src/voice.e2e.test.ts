/// <reference lib="dom" />
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { API, STREAM_EVENT } from '../../shared/api.ts';
import { TRADER_BROWSER, mantraRead } from './browser-fixtures.ts';
import { openDatabase } from './db/database.ts';
import { createDesk } from './desk.ts';
import { createPushFeed } from './http.ts';
import { fakeServer } from './mcp/fake-mcp-server.ts';
import { registerVoiceTools } from './mcp/voice-tools.ts';
import { buildServer } from './server.ts';
import type { BrokerGateway } from './broker/gateway.ts';
import { simulationOn, type Scripted } from './test-fixtures.ts';
import { createExecutionStore } from './trades/execution-store.ts';
import { createDeskVoice, type DeskVoice } from './voice/desk-voice.ts';

// The desk driven by voice, in a real browser: Hermes' tools called as the MCP server would during a voice turn, their
// commands carried by the live stream to the page that talks, which brings up the stock, adds the indicator, prepares
// the order in the ticket. The microphone is Chromium's fake one; the turns it would send are answered « nothing heard »,
// the words being given here. Run with `npm run test:e2e`; E2E_SHOTS=<folder> keeps a screenshot of each step.
const RUN = process.env.E2E_TESTS === '1';
const WEB_ROOT = fileURLToPath(new URL('../../dist/web', import.meta.url));
const SHOTS = process.env.E2E_SHOTS;
const VIEWPORT = { width: 1440, height: 900 };
const SETTLE_MS = 800;
const STEP_TIMEOUT_MS = 10_000;

describe.skipIf(!RUN)('the desk driven by voice', { timeout: 60_000 }, () => {
  let browser: Browser;
  let app: ReturnType<typeof buildServer>;
  let page: Page;
  let voice: DeskVoice;
  let broker: Scripted<BrokerGateway>;
  let call: ReturnType<typeof fakeServer>['call'];

  const shot = async (name: string) => {
    if (!SHOTS) return;
    mkdirSync(SHOTS, { recursive: true });
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(SHOTS, `${name}.png`) });
  };
  // The trader speaks: the words the engine heard, told to the page whose conversation it is.
  const said = async (words: string) => {
    const session = await page.locator('[role=status][data-session]').getAttribute('data-session');
    voice.begin(session!, words);
  };
  const cards = () => page.getByRole('list', { name: 'What Hermes did' }).getByRole('listitem');
  const stock = () => page.evaluate(() => JSON.parse(localStorage.getItem('flight-desk:layout') ?? '{}').symbol as string | undefined);
  const chart = <T,>(field: string) => page.evaluate((f) => JSON.parse(localStorage.getItem('flight-desk:chart') ?? '{}')[f], field) as Promise<T>;

  beforeAll(async () => {
    if (!existsSync(`${WEB_ROOT}/index.html`)) throw new Error(`No page on ${WEB_ROOT}: run npm run build.`);
    browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
  });
  afterAll(() => browser?.close());

  beforeEach(async () => {
    const db = openDatabase(':memory:');
    // The Simulation holding 20 AAPL, bought an hour ago.
    createExecutionStore(db).record([{ execId: 'aapl', permId: 1, orderRef: null, symbol: 'AAPL', currency: 'USD', side: 'BUY', qty: 20, price: 180, executedAt: Date.now() - 3_600_000, fxToBase: 1, commission: 1 }]);
    ({ broker } = await simulationOn(db));
    const pushes = createPushFeed();
    voice = createDeskVoice((event) => pushes.push(STREAM_EVENT.voice, event));
    const desk = createDesk(db, broker, Date.now, { voice });
    app = buildServer({ ...desk, allowedHosts: new Set(['127.0.0.1']), logger: false, webRoot: WEB_ROOT, pushes: pushes.feed });
    const url = await app.listen({ host: '127.0.0.1', port: 0 });
    const tools = fakeServer();
    registerVoiceTools(tools.server, { voice, instruments: () => broker.instruments(), account: desk.account, watchlists: () => desk.watchlists.all(), lastPrice: async () => 112 });
    call = tools.call;

    const context = await browser.newContext({ viewport: VIEWPORT, permissions: ['microphone'], ...TRADER_BROWSER });
    page = await context.newPage();
    page.setDefaultTimeout(STEP_TIMEOUT_MS);
    await mantraRead(page);
    // The fake microphone's tone is no sentence: nothing heard, the words come from the test.
    await page.route(`**${API.voice}`, (route) => route.fulfill({ json: { installed: true } }));
    await page.route(`**${API.voiceTurn}**`, (route) => route.fulfill({ status: 204 }));
    await page.goto(url);
    await page.getByRole('button', { name: 'Buy', exact: true }).waitFor();
    await page.waitForTimeout(SETTLE_MS);
    await page.keyboard.press('ControlOrMeta+e');
    await page.locator('[role=status][data-session]').waitFor();
  });
  afterEach(async () => {
    await page.context().close();
    await app.close();
    broker.close?.();
  });

  it('takes turns by the one key, and Escape closes it once a dialog open over it is closed; a button opens it too', async () => {
    const status = page.locator('[role=status][data-session]');
    await expect.poll(() => status.textContent()).toContain('Hermes is listening');
    // Sent, the fake microphone's tone answered « nothing heard », or nothing said: Hermes waits for the key.
    await page.keyboard.press('ControlOrMeta+e');
    await expect.poll(() => status.textContent()).toContain('Hermes is waiting');
    await page.getByRole('button', { name: /^Talk/ }).click();
    await expect.poll(() => status.textContent()).toContain('Hermes is listening');
    await shot('0-listening');

    // A letter typed on the chart opens the search, a modal: Escape closes it, and leaves the voice open.
    await page.keyboard.press('a');
    const search = page.getByRole('dialog', { name: 'Search for a symbol' });
    await search.waitFor();
    await page.keyboard.press('Escape');
    await search.waitFor({ state: 'hidden' });
    await page.waitForTimeout(300);
    expect(await status.count()).toBe(1);
    await page.keyboard.press('Escape');
    await status.waitFor({ state: 'detached' });

    // Without a keyboard: the button beside Hermes' bubble opens it and listens.
    await page.getByRole('button', { name: /^Talk to Hermes/ }).click();
    await expect.poll(() => status.textContent()).toContain('Hermes is listening');
  });

  it('brings up the stock, its unit and an indicator said aloud, and shows the words and what was done', async () => {
    await said('Put Nvidia on fifteen minutes with the RSI');
    await call('show_on_desk', { symbol: 'NVDA', period: '15m' });
    await call('set_indicators', { add: ['RSI'] });
    await page.getByLabel('What Hermes heard').getByText('“Put Nvidia on fifteen minutes with the RSI”').waitFor();
    // As wide as the bar under it, whatever was said, never the side column's width.
    const [words, bar] = await Promise.all([page.getByLabel('What Hermes heard').boundingBox(), page.locator('.hermes-voice').boundingBox()]);
    expect(words!.width).toBeCloseTo(bar!.width, 0);
    await expect.poll(() => cards().allTextContents()).toEqual(['✓NVDA · 15m', '✓+ RSI']);
    await expect.poll(stock).toBe('NVDA');
    await expect.poll(() => chart<string>('period')).toBe('15m');
    await expect.poll(async () => (await chart<{ name: string }[]>('indicators')).map((each) => each.name)).toContain('RSI');
    await shot('1-show');
  });

  it('prepares a trade in the ticket, sized as the engine said, and sends nothing', async () => {
    await said('Buy Nvidia at 112, stop 108, target 125');
    const answer = (await call('prepare_order', { symbol: 'NVDA', side: 'buy', entry: 112, stop: 108, target: 125 })) as { qty: number };
    const order = page.getByRole('dialog', { name: 'Order' });
    await order.getByRole('button', { name: new RegExp(`^Buy ${answer.qty} NVDA at 112`) }).waitFor();
    await expect.poll(() => page.locator('[data-tone=prepared]').count()).toBe(1);
    await shot('2-trade');
    expect(broker.calls).toEqual([]);
  });

  it('brings a prepared trade’s tool on its own stock alone, left there by an order prepared on another', async () => {
    const posed = page.getByRole('button', { name: 'Remove the long position' });
    await said('Buy Nvidia at 112, stop 108, target 125');
    await call('prepare_order', { symbol: 'NVDA', side: 'buy', entry: 112, stop: 108, target: 125 });
    await posed.waitFor();
    expect(await stock()).toBe('NVDA');
    await said('Sell half of Apple');
    await call('prepare_exit', { symbol: 'AAPL', fraction: 0.5 });
    await page.getByRole('dialog', { name: 'Order' }).getByRole('button', { name: /^Sell 10 AAPL at market$/ }).waitFor();
    expect(await posed.count()).toBe(0);
    // The page opens its stream again on each stock: a command sent in that instant would be lost.
    await page.waitForTimeout(SETTLE_MS);
    await call('show_on_desk', { symbol: 'NVDA' });
    await expect.poll(stock).toBe('NVDA');
    await page.getByRole('dialog', { name: 'Order' }).getByRole('button', { name: /^Buy \d+ NVDA at 112/ }).waitFor();
  });

  it('prepares the exit of half a position, then the cancel of a working order, each waiting for the trader', async () => {
    const placed = await broker.placeSingle({ symbol: 'NVDA', action: 'BUY', orderType: 'LMT', price: 100, qty: 10, ref: 'voice-e2e' });
    await said('Sell half of Apple');
    await call('prepare_exit', { symbol: 'AAPL', fraction: 0.5 });
    const order = page.getByRole('dialog', { name: 'Order' });
    await order.getByRole('button', { name: /^Sell 10 AAPL at market$/ }).waitFor();
    await shot('3-exit');

    await said('Cancel my buy order on Nvidia');
    await call('prepare_cancel', { symbol: 'NVDA', level: 'entry' });
    await expect.poll(stock).toBe('NVDA');
    await page.getByRole('dialog', { name: "Cancel order" }).getByText("Cancel the entry on NVDA?").waitFor();
    await shot('4-cancel');
    expect(broker.calls).toEqual(['voice-e2e']);
    expect(placed.brokerOrderId).toBeTruthy();
  });

  it('leaves the page alone when another conversation is the one talking', async () => {
    voice.begin('another-page', 'Show Apple');
    expect(voice.command({ kind: 'show', symbol: 'AAPL', view: 'chart' }, 'AAPL')).toBe(true);
    await said('And Nvidia?');
    await call('show_on_desk', { symbol: 'NVDA' });
    await expect.poll(stock).toBe('NVDA');
    expect(await cards().allTextContents()).toEqual(['✓NVDA']);
  });
});
