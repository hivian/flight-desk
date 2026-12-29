import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page, type Request } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { OrderRequest } from '../../shared/schemas.ts';
import { openDatabase, type Db } from './db/database.ts';
import type { buildServer } from './server.ts';
import { ScriptedBroker, serveDesk, serveSimulation, type Scripted } from './test-fixtures.ts';
import type { BrokerGateway } from './broker/gateway.ts';
import { TRADER_BROWSER, mantraRead } from './browser-fixtures.ts';
import { createExecutionStore } from './trades/execution-store.ts';
import { createAnalysisStore } from './analysis/analysis-store.ts';
import { priceOf } from './testing/generated-market.ts';

// The trader's path in a real browser, against the built interface served by the engine on the Simulation (the fake
// Alpaca, US stocks), and on the IBKR double for what only an IBKR account has. Run with `npm run test:e2e`, which
// builds the interface first.
const RUN = process.env.E2E_TESTS === '1';
const WEB_ROOT = fileURLToPath(new URL('../../dist/web', import.meta.url));
const ORDERS_PATH = '**/api/orders';
const TEST_MS = 30_000;
// The ticket ignores a confirmation this soon after opening its summary (Ticket.tsx).
const CONFIRM_DELAY_MS = 700;

describe.skipIf(!RUN)('order workflow in the browser', { timeout: TEST_MS }, () => {
  let browser: Browser;
  let db: Db;
  let broker: Scripted<BrokerGateway>;
  let app: ReturnType<typeof buildServer>;
  let url: string;
  let page: Page;
  let sent: OrderRequest[];

  const startEngine = async (options: { failures?: number; delayMs?: number } = {}) => {
    ({ app, url, broker } = await serveSimulation(db, WEB_ROOT, {}, options));
  };
  // An IBKR account (the IBKR double, in euros): a link that drops, trades placed outside the desk.
  const startIbkr = async () => {
    broker = new ScriptedBroker({ now: Date.now });
    ({ app, url } = await serveDesk(db, broker, WEB_ROOT));
  };
  // The Simulation's order ids, as it names a bracket: its run, the order's rank, the stock.
  const sentAs = (rank: number) => new RegExp(`^Buy order sent: order SIM-[a-z0-9]+-${rank}-NVDA\\.$`);

  const decisions = () => db.prepare('SELECT client_order_id AS id, request_json AS request FROM trade_decision').all() as { id: string; request: string }[];
  const status = (text: RegExp) => page.getByRole('status').filter({ hasText: text }).first().waitFor();
  const sendButton = () => page.getByRole('button', { name: /^Buy \d/ });
  const confirmButton = () => page.getByRole('button', { name: "Confirm and send" });
  const sendOrder = async () => {
    await sendButton().click();
    await confirmButton().waitFor();
    await page.waitForTimeout(CONFIRM_DELAY_MS);
    await confirmButton().click();
  };
  const pendingOrders = () => page.locator('section', { has: page.getByRole('heading', { name: 'Working orders' }) });

  async function preparePlan(): Promise<void> {
    await page.goto(url);
    await page.getByRole('button', { name: /Symbol: .*, .*\./ }).click();
    await page.getByRole('combobox', { name: 'Ticker, name or ISIN of the symbol' }).fill('NVDA');
    await page.getByRole('option', { name: /^NVDA\b/ }).click();
    await page.getByRole('button', { name: 'Buy', exact: true }).click();
    await page.getByLabel("Order with stop and target").check();
  }

  const ticket = () => page.getByRole('dialog', { name: 'Order', exact: true });
  const choice = (name: string) => ticket().getByRole('radio', { name, exact: true });
  const openTicket = () => page.getByRole('button', { name: 'Buy', exact: true }).click();
  const pickStock = async (symbol: string) => {
    await page.getByRole('button', { name: /Symbol: .*, .*\./ }).click();
    await page.getByRole('combobox', { name: 'Ticker, name or ISIN of the symbol' }).fill(symbol);
    await page.getByRole('option', { name: new RegExp(`^${symbol}\\b`) }).click();
    await page.getByRole('button', { name: new RegExp(`^Symbol: ${symbol},`) }).waitFor();
  };
  const ordered = () => decisions().map(({ request }) => JSON.parse(request) as OrderRequest);

  // Hermes' reading of NVDA, a purchase just under the last price: his plan, opened in the ticket from his window.
  const HERMES_REASONS = { thesis: expect.stringMatching(/^Hermes’ analysis of .*: The trend holds\.$/), invalidation: 'A close under the stop.' };
  const hermesReads = () => {
    const at = (share: number) => Number((priceOf('NVDA') * share).toFixed(2));
    const analyses = createAnalysisStore(db);
    const asked = analyses.create({ symbol: 'NVDA', period: '1D', kind: 'standard', session: 'regular', question: '', indicators: [], visible: null }, Date.now());
    analyses.record(asked.id, { answer: 'The trend holds.', bias: 'haussier', chosenIndicators: [], drawingIds: [], plan: { entry: at(0.97), stop: at(0.85), target: at(1.3), invalidation: HERMES_REASONS.invalidation } }, Date.now());
  };
  const openHermesPlan = async () => {
    if (!(await page.getByRole('button', { name: 'Make a plan' }).isVisible())) await page.getByTitle(/^Ask Hermes|Hermes answered/).first().click();
    await page.getByRole('button', { name: 'Make a plan' }).click();
    await ticket().getByRole('button', { name: /^Buy \d+ NVDA at \d/ }).waitFor();
  };
  // The next order refused by the engine, as when the broker is down: known not to be sent.
  const refuseOnce = () => page.route(ORDERS_PATH, (route) => route.fulfill({ status: 409, json: { error: 'The broker is away: the order was not sent.' } }), { times: 1 });

  beforeAll(async () => {
    if (!existsSync(`${WEB_ROOT}/index.html`)) throw new Error(`No page on ${WEB_ROOT}: run npm run build.`);
    browser = await chromium.launch();
  });
  afterAll(() => browser?.close());

  beforeEach(async () => {
    db = openDatabase(':memory:');
    // Followed from the start: the fills the tests record are the desk's, not an older history.
    sent = [];
    page = await browser.newPage(TRADER_BROWSER);
    await mantraRead(page);
    page.on('request', (request: Request) => {
      if (request.method() === 'POST' && request.url().endsWith('/api/orders')) sent.push(request.postDataJSON() as OrderRequest);
    });
  });
  afterEach(async () => {
    await page.close();
    if (app.server.listening) await app.close();
  });

  it('sends the plan drawn on the chart, past a limit too as the limits only warn, and keeps it in the journal with its setup', async () => {
    await startEngine();
    await preparePlan();
    await page.getByRole('group', { name: 'Setup' }).getByRole('button', { name: 'Pullback' }).click();
    await sendOrder();

    // Confirmed, the summary and the order's window close; the outcome is told at the foot of the screen.
    await status(sentAs(1));
    expect(await page.getByRole('dialog', { name: 'Order' }).isVisible()).toBe(false);
    expect(broker.calls).toHaveLength(1);
    expect(decisions()).toHaveLength(1);
    // The plan posed at the last price has a tight stop: at its risk it puts much of the Simulation's capital in NVDA.
    expect(JSON.parse(decisions()[0]!.request)).toMatchObject({ decision: { setup: 'pullback' }, acknowledgedBreaches: expect.arrayContaining(['POSITION_PCT']) });
  });

  it('opens the summary on a double click without sending, then sends once on confirmation', async () => {
    await startEngine({ delayMs: 300 });
    await preparePlan();
    await sendButton().dblclick();

    // The second click lands on the summary's buttons; whichever it hits, nothing leaves.
    await page.waitForTimeout(CONFIRM_DELAY_MS);
    expect(sent).toHaveLength(0);
    if (await confirmButton().isVisible()) await confirmButton().click();
    else await sendOrder();
    await status(/^Buy order sent/);
    expect(sent).toHaveLength(1);
    expect(broker.calls).toHaveLength(1);
  });

  it('moves the stop of a sent order, then cancels the order from the ticket', async () => {
    await startEngine();
    await preparePlan();
    // Just over the stop, itself under the last low: closer to the market, the bar under way during the American session
    // has already traded there, and the entry fills at once.
    const plan = page.getByRole('dialog', { name: 'Order' });
    const entry = plan.getByLabel('Entry', { exact: true });
    await entry.fill((Number((await plan.getByLabel('Stop', { exact: true }).inputValue())) + 0.3).toFixed(2));
    await entry.press('Enter');
    await sendOrder();
    await status(/^Buy order sent/);
    // Confirmed, the order's window closed: the chart's buy button opens it again on the order sent.
    await page.getByRole('button', { name: 'Buy', exact: true }).click();

    const stopPrice = pendingOrders().getByLabel('Stop price');
    // Ten cents lower: the risk stays within the 1 % a trade, whatever the stop the plan was posed with.
    const newStop = (Number((await stopPrice.inputValue())) - 0.1).toFixed(2);
    await stopPrice.fill(newStop);
    await pendingOrders().getByRole('button', { name: 'Apply' }).click();
    await pendingOrders().getByText(`The stop moves to ${newStop}.`).waitFor();
    expect(broker.account().orders.find((o) => o.ownedByDesk && o.role === 'stop')?.price).toBe(Number(newStop));

    await pendingOrders().getByRole('listitem').filter({ hasText: 'Buy' }).getByRole('button', { name: 'Cancel' }).click();
    // Asked first: the entry, its account, and its stop and target going with it.
    const asked = page.getByRole('dialog', { name: "Cancel order" });
    await asked.getByText('Its stop and target are cancelled too.').waitFor();
    await asked.getByRole('button', { name: "Cancel order" }).click();
    // The stock's last order gone, its confirmation stays where the section was.
    await pendingOrders().getByText('Order cancelled.').waitFor();
    expect(broker.account().orders.filter((o) => o.ownedByDesk)).toEqual([]);
    expect(db.prepare('SELECT change FROM order_change ORDER BY id').all()).toEqual([{ change: 'price' }, { change: 'cancel' }]);
  });

  it('resends the same order when the answer is lost, and the engine does not place it twice', async () => {
    await startEngine();
    let answered = false;
    await page.route(ORDERS_PATH, async (route) => {
      if (answered) return route.continue();
      answered = true;
      await route.fetch();
      await route.abort('connectionreset');
    });
    await preparePlan();
    await sendOrder();

    await status(/the order may have been sent/);
    await page.getByRole('button', { name: 'Resend the same order' }).click();
    await status(/.*: order .*, already recorded, no duplicate\./);
    expect(sent.map((order) => order.clientOrderId)).toEqual([sent[0]!.clientOrderId, sent[0]!.clientOrderId]);
    expect(broker.calls).toHaveLength(1);
    expect(decisions()).toHaveLength(1);
  });

  it('resends after a broker failure', async () => {
    await startEngine({ failures: 1 });
    await preparePlan();
    await sendOrder();

    await status(/The broker did not confirm the order \(connection lost\)/);
    await page.getByRole('button', { name: 'Resend the same order' }).click();
    await status(sentAs(1));
    expect(broker.calls).toEqual([sent[0]!.clientOrderId, sent[0]!.clientOrderId]);
  });

  // 29 Dec. 2026: only the first send put the size back; after a resend, the next order kept the shares of the one gone.
  it('sizes the order after one resent anew, on the default risk, and leaves it as it was while its resend is refused or unknown', async () => {
    await startEngine();
    await preparePlan();
    const quantity = ticket().getByRole('textbox', { name: 'Quantity' });
    const setup = ticket().getByRole('group', { name: 'Setup' }).getByRole('button', { name: 'Pullback' });
    await setup.click();
    await quantity.fill('7');
    const lost = () => page.route(ORDERS_PATH, (route) => route.abort('connectionreset'), { times: 1 });
    const resend = page.getByRole('button', { name: 'Resend the same order' });
    await lost();
    await sendOrder();
    await status(/the order may have been sent/);
    await lost();
    await resend.click();
    await status(/No answer from the engine/);
    await refuseOnce();
    await resend.click();
    await status(/^The broker is away: the order was not sent\./);
    expect(await quantity.inputValue()).toBe('7');
    expect(await setup.getAttribute('aria-pressed')).toBe('true');

    await resend.click();
    await status(sentAs(1));
    await openTicket();
    await expect.poll(() => choice('0.5%').isChecked()).toBe(true);
    expect(await quantity.inputValue()).not.toBe('7');
    expect(await setup.getAttribute('aria-pressed')).toBe('false');
    await sendOrder();
    await status(sentAs(2));
    const [first, second] = ordered();
    expect(first).toMatchObject({ qty: 7, decision: { setup: 'pullback' } });
    expect(second!.qty).not.toBe(7);
    expect(second!.decision).toEqual({});
  });

  it('sizes anew the stock whose order was resent, back from a reload or from another chart, never the order prepared on that other one', async () => {
    await startEngine();
    const post = async (path: string, body: unknown) => (await fetch(`${url}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json() as Promise<{ watchlists: { id: string }[] }>;
    const list = (await post('/api/watchlists', { name: 'Main list' })).watchlists[0]!.id;
    await post(`/api/watchlists/${list}/items`, { symbol: 'MSFT', currency: 'USD', exchange: 'NASDAQ' });
    await preparePlan();
    await pickStock('MSFT');
    await page.getByLabel('Order with stop and target').check();
    await ticket().getByRole('textbox', { name: 'Quantity' }).fill('5');
    await pickStock('NVDA');
    await ticket().getByRole('textbox', { name: 'Quantity' }).fill('7');
    await page.route(ORDERS_PATH, (route) => route.abort('connectionreset'), { times: 1 });
    await sendOrder();
    await status(/the order may have been sent/);
    await page.reload();
    await status(/Interrupted before the engine answered/);
    // The search waits for the order's fate; the lists do not.
    await page.getByRole('list', { name: 'Symbols of Main list' }).getByRole('button', { name: /^MSFT/ }).click();
    await page.getByRole('button', { name: /^Symbol: MSFT,/ }).waitFor();
    await page.getByRole('button', { name: 'Resend the same order' }).click();
    await status(sentAs(1));
    await openTicket();
    await ticket().getByRole('button', { name: 'Buy 5 MSFT at market' }).waitFor();
    await pickStock('NVDA');
    await expect.poll(() => choice('0.5%').isChecked()).toBe(true);
    expect(await ticket().getByRole('textbox', { name: 'Quantity' }).inputValue()).not.toBe('7');
  });

  it('keeps an unconfirmed order across a reload, on its chart, until it is resent', async () => {
    await startEngine();
    await page.route(ORDERS_PATH, (route) => route.abort('connectionreset'), { times: 1 });
    await preparePlan();
    await sendOrder();
    await status(/the order may have been sent/);

    await page.reload();
    await status(/Interrupted before the engine answered: the order may have been sent\./);
    await page.getByRole('button', { name: /^Symbol: NVDA,/ }).waitFor();
    // Its plan is back on the chart, and stays there until its fate is known.
    const posed = page.getByRole('button', { name: 'Remove the long position' });
    await posed.click();
    await page.keyboard.press('ControlOrMeta+z');
    expect(await posed.count()).toBe(1);
    expect(await page.getByLabel('Order with stop and target').isDisabled()).toBe(true);
    await page.getByRole('button', { name: 'Resend the same order' }).click();

    await status(sentAs(1));
    expect(sent.map((order) => order.clientOrderId)).toEqual([sent[0]!.clientOrderId, sent[0]!.clientOrderId]);
    await page.reload();
    await page.getByRole('button', { name: 'Buy', exact: true }).waitFor();
  });

  // 29 Dec. 2026: a page loaded again kept the levels of a tool alone, its order back at the market on the default risk.
  it('sends an order prepared before a reload as it was: its type, its risk or its shares, each stock its own', async () => {
    await startEngine();
    await preparePlan();
    await choice('Limit').click();
    await choice('0.25%').click();
    const label = await sendButton().innerText();
    await pickStock('MSFT');
    await page.getByLabel('Order with stop and target').check();
    await ticket().getByRole('textbox', { name: 'Quantity' }).fill('7');
    await ticket().getByRole('button', { name: 'Buy 7 MSFT at market' }).waitFor();

    await page.reload();
    await openTicket();
    await ticket().getByRole('button', { name: 'Buy 7 MSFT at market' }).waitFor();
    await pickStock('NVDA');
    await expect.poll(() => sendButton().innerText()).toBe(label);
    expect(await choice('Limit').isChecked()).toBe(true);
    expect(await choice('0.25%').isChecked()).toBe(true);
    await sendOrder();
    await status(sentAs(1));
    expect(ordered()).toMatchObject([{ symbol: 'NVDA', orderType: 'LMT', qty: Number(label.match(/^Buy ([\d,]+) /)![1]!.replaceAll(',', '')) }]);
  });

  it('opens a tool kept from before the update as a limit at its entry, a new one still at the market', async () => {
    const last = priceOf('NVDA');
    const levels = { side: 'LONG', entry: Math.round(last * 0.9), stop: Math.round(last * 0.8), target: Math.round(last * 1.2) };
    await page.addInitScript((plan) => {
      if (!localStorage.getItem('flight-desk:trade-tools')) localStorage.setItem('flight-desk:trade-tools', JSON.stringify({ NVDA: plan }));
    }, levels);
    await startEngine();
    await page.goto(url);
    await pickStock('NVDA');
    await openTicket();
    await ticket().getByRole('button', { name: new RegExp(`^Buy \\d+ NVDA at ${levels.entry}`) }).waitFor();
    expect(await choice('Limit').isChecked()).toBe(true);
    // Taken off, then posed again: nothing of the first is left.
    await page.getByLabel('Order with stop and target').uncheck();
    await page.getByLabel('Order with stop and target').check();
    await ticket().getByRole('button', { name: /^Buy \d+ NVDA at market$/ }).waitFor();
  });

  it('brings an order of unknown fate back with the type it was sent with', async () => {
    await startEngine();
    await page.route(ORDERS_PATH, (route) => route.abort('connectionreset'), { times: 1 });
    await preparePlan();
    // Neither the market nor the limit an order could fall back on.
    const entry = ticket().getByLabel('Entry', { exact: true });
    await entry.fill((priceOf('NVDA') * 1.01).toFixed(2));
    await entry.press('Enter');
    await choice('Stop').click();
    await sendOrder();
    await status(/the order may have been sent/);

    await page.reload();
    await status(/Interrupted before the engine answered/);
    await expect.poll(() => choice('Stop').isChecked()).toBe(true);
    await page.getByRole('button', { name: 'Abandon this order' }).click();
    expect(sent).toMatchObject([{ orderType: 'STP' }]);
    await openTicket();
    expect(await choice('Stop').isChecked()).toBe(true);
  });

  it("keeps Hermes' reasons with his plan through a reload and a refusal, until its order has left", async () => {
    await startEngine();
    hermesReads();
    await preparePlan();
    await openHermesPlan();
    await page.reload();
    await openTicket();
    await refuseOnce();
    await sendOrder();
    // Refused, the ticket opens again on why: sent again, the order says whose plan it is.
    await status(/^The broker is away: the order was not sent\.$/);
    await sendOrder();
    await status(sentAs(1));
    expect(ordered()).toMatchObject([{ orderType: 'LMT', decision: HERMES_REASONS }]);
    // The next one, on the plan left on the chart, is the trader's own.
    await openTicket();
    await sendOrder();
    await expect.poll(() => ordered().length).toBe(2);
    expect(ordered()[1]!.decision).toEqual({});
  });

  it("lets Hermes' reasons go with a ticket closed on his plan, the plan itself left on the chart after a reload", async () => {
    await startEngine();
    hermesReads();
    await preparePlan();
    await openHermesPlan();
    await page.reload();
    await openTicket();
    await page.getByRole('button', { name: 'Close the order' }).click();
    await openTicket();
    await sendOrder();
    await status(sentAs(1));
    expect(ordered()).toMatchObject([{ orderType: 'LMT' }]);
    expect(ordered()[0]!.decision).toEqual({});
  });

  it("turns Hermes' plan the other way without his reasons, and Cmd+Z puts them back with it", async () => {
    await startEngine();
    hermesReads();
    await preparePlan();
    await openHermesPlan();
    const label = await sendButton().innerText();
    const short = ticket().getByRole('button', { name: /^Sell short \d+ NVDA at \d/ });
    await choice('Sell short').click();
    await short.waitFor();
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => sendButton().innerText()).toBe(label);
    // The order alone is back on that side with it.
    await page.getByLabel('Order with stop and target').uncheck();
    expect(await choice('Buy').isChecked()).toBe(true);
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => sendButton().innerText()).toBe(label);
    await sendOrder();
    await status(sentAs(1));
    expect(ordered()).toMatchObject([{ side: 'LONG', decision: HERMES_REASONS }]);

    await openHermesPlan();
    await choice('Sell short').click();
    await short.click();
    await confirmButton().click();
    await status(/^Short sale sent/);
    expect(ordered()[1]).toMatchObject({ side: 'SHORT', orderType: 'LMT' });
    expect(ordered()[1]!.decision).toEqual({});
  });

  it("holds Hermes' reasons on a phone the same way, its tool gone with its order and never kept", async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await startEngine();
    hermesReads();
    const tab = (name: string) => page.getByRole('radiogroup', { name: 'View', exact: true }).getByRole('radio', { name });
    const kept = () => page.evaluate(() => localStorage.getItem('flight-desk:trade-tools'));
    const plan = async () => {
      await tab('Hermes').click();
      await page.getByRole('button', { name: 'Make a plan' }).click();
      await ticket().getByRole('textbox', { name: 'Entry', exact: true }).waitFor();
    };
    const toItsEnd = () => ticket().locator('[data-read-through]').evaluate((order) => order.scrollTo(0, order.scrollHeight));
    // Nothing leaves before the whole order was seen; then the thumb slid, here by its key.
    const slide = async () => {
      await toItsEnd();
      await ticket().getByRole('button', { name: /^(Buy|Sell short) \d+ NVDA at/ }).click();
      const thumb = page.getByRole('slider', { name: /^Slide to send/ });
      await expect.poll(() => thumb.getAttribute('aria-disabled')).toBe('false');
      await thumb.press('End');
    };
    await page.goto(url);
    await tab('Chart').click();
    await pickStock('NVDA');
    await plan();
    await refuseOnce();
    await slide();
    await status(/^The broker is away: the order was not sent\.$/);
    await slide();
    await status(sentAs(1));
    expect(ordered()).toMatchObject([{ orderType: 'LMT', decision: HERMES_REASONS }]);
    expect(JSON.parse((await kept()) ?? '{}')).toEqual({});

    await plan();
    await toItsEnd();
    await choice('Sell short').click();
    await slide();
    await status(/^Short sale sent/);
    expect(ordered()[1]).toMatchObject({ side: 'SHORT' });
    expect(ordered()[1]!.decision).toEqual({});

    await plan();
    await page.reload();
    await tab('Chart').click();
    // The short sale above filled: selling opens an order more, posed anew at the market.
    await page.getByRole('button', { name: 'Sell', exact: true }).click();
    await ticket().getByRole('button', { name: /^Sell short \d+ NVDA at market/ }).waitFor();
    expect(JSON.parse((await kept()) ?? '{}')).toEqual({});
  });

  it('shows a disconnected broker and blocks the order until the link is back, on an IBKR account', async () => {
    await startIbkr();
    broker.offline = true;
    await preparePlan();

    await page.getByRole('alert').filter({ hasText: 'IBKR disconnected' }).waitFor();
    await status(/IBKR is disconnected: nothing can be sent until it reconnects\./);
    expect(await sendButton().isDisabled()).toBe(true);
    // The caution's button opens the account in use again, as the account menu does.
    const switched = page.waitForRequest((request) => request.url().endsWith('/api/account/switch') && request.method() === 'POST');
    await page.getByRole('alert').filter({ hasText: 'IBKR disconnected' }).getByRole('button', { name: /Reconnect the .*/ }).click();
    await switched;
  });

  it('shows an unreachable engine', async () => {
    await startEngine();
    await page.goto(url);
    await page.getByRole('button', { name: 'Buy', exact: true }).waitFor();
    // An engine that stops drops its open streams; close() alone would wait for them.
    const stopped = app.close();
    app.server.closeAllConnections();
    await stopped;

    await page.getByRole('alert').filter({ hasText: 'Engine unreachable' }).waitFor();
  });

  it('keeps a drawing across a reload, and deletes it with Backspace', async () => {
    await startEngine();
    const saved = () => db.prepare('SELECT symbol, tool FROM chart_drawing').all();
    const until = async (done: () => boolean) => {
      for (let tries = 0; !done() && tries < 50; tries += 1) await page.waitForTimeout(100);
    };
    await page.goto(url);
    await page.getByRole('button', { name: 'Buy', exact: true }).waitFor();
    const chartBox = (await page.locator('main').boundingBox())!;
    const spot = { x: chartBox.x + chartBox.width * 0.4, y: chartBox.y + chartBox.height * 0.35 };

    await page.getByRole('button', { name: 'Lines: all tools' }).click();
    await page.getByRole('menuitemradio', { name: 'Horizontal line' }).click();
    await page.mouse.click(spot.x, spot.y);
    await until(() => saved().length === 1);
    expect(saved()).toEqual([{ symbol: 'AAPL', tool: 'horizontalStraightLine' }]);

    await page.reload();
    await page.getByRole('button', { name: 'Buy', exact: true }).waitFor();
    // The drawing comes back some time after the page: picked and deleted again until it was there.
    for (let tries = 0; saved().length > 0 && tries < 20; tries += 1) {
      await page.mouse.click(spot.x, spot.y);
      await page.keyboard.press('Backspace');
      await page.waitForTimeout(250);
    }
    expect(saved()).toEqual([]);
  });

  it('changes a limit with its reason, and the journal keeps the change', async () => {
    await startEngine();
    await page.goto(url);
    await page.getByRole('radio', { name: 'Rules' }).click();
    const dayLoss = page.getByRole('listitem').filter({ hasText: 'Day loss' });

    await dayLoss.getByRole('button', { name: 'Change' }).click();
    await dayLoss.getByLabel('New value').fill('2.5');
    await dayLoss.getByRole('button', { name: 'Save' }).click();
    await dayLoss.getByText('Write why you change this limit.').waitFor();
    await dayLoss.getByLabel('Why are you changing it?').fill('Paper account, old positions without a stop');
    await dayLoss.getByRole('button', { name: 'Save' }).click();

    await dayLoss.getByText(/^2\.5%$/).waitFor();
    // The history, folded at the foot of the page.
    await page.getByRole('heading', { name: 'Change history (1)' }).click();
    await page.getByRole('cell', { name: 'Paper account, old positions without a stop' }).waitFor();
    expect(db.prepare("SELECT kind, value, reason FROM risk_limit_change WHERE kind = 'DAY_LOSS_PCT'").all()).toEqual([
      { kind: 'DAY_LOSS_PCT', value: 2.5, reason: 'Paper account, old positions without a stop' },
    ]);
  });

  it('lets an order go while a trade placed elsewhere has no thesis, listed as any other, on an IBKR account', async () => {
    await startIbkr();
    createExecutionStore(db).record([
      { execId: 'tws-1', permId: 7, orderRef: null, symbol: 'TTE', currency: 'EUR', side: 'BUY', qty: 10, price: 58, executedAt: Date.now() - 120_000, fxToBase: 1, commission: 3 },
      { execId: 'tws-2', permId: 8, orderRef: null, symbol: 'TTE', currency: 'EUR', side: 'SELL', qty: 10, price: 61, executedAt: Date.now() - 60_000, fxToBase: 1, commission: 3 },
    ]);
    await preparePlan();
    await page.getByRole('status').filter({ hasText: /By sending, you accept a loss of .* if .* hits .*\./ }).waitFor();
    expect(await sendButton().isDisabled()).toBe(false);

    await page.getByRole('radio', { name: 'Trades' }).click();
    // Listed as any other, with no thesis asked; its setup set here afterwards, a mistake ticked once closed.
    await page.getByRole('row').filter({ hasText: 'TTE' }).first().waitFor();
    await page.getByRole('combobox', { name: 'Setup of the TTE trade' }).selectOption({ label: 'Pullback' });
    await page.getByRole('button', { name: 'Mistakes of the TTE trade' }).click();
    await page.getByRole('checkbox', { name: 'FOMO' }).check();
    const tags = () => db.prepare('SELECT setup, mistakes FROM trade_tag WHERE trade_id = ?').get('tws-1');
    await expect.poll(tags).toEqual({ setup: 'pullback', mistakes: '["fomo"]' });
  });

  it('forgets an abandoned send', async () => {
    await startEngine();
    await page.route(ORDERS_PATH, (route) => route.abort('connectionreset'), { times: 1 });
    await preparePlan();
    await sendOrder();
    await status(/the order may have been sent/);

    await page.getByRole('button', { name: 'Abandon this order' }).click();
    // Nothing left to resend, the window confirmed shut stays shut.
    await page.getByRole('dialog', { name: 'Order' }).waitFor({ state: 'hidden' });
    await page.reload();
    await page.getByRole('button', { name: 'Buy', exact: true }).waitFor();
    expect(decisions()).toEqual([]);
  });
});
