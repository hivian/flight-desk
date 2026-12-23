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
  const sentAs = (rank: number) => new RegExp(`^Achat envoyé : ordre SIM-[a-z0-9]+-${rank}-NVDA\\.$`);

  const decisions = () => db.prepare('SELECT client_order_id AS id, request_json AS request FROM trade_decision').all() as { id: string; request: string }[];
  const status = (text: RegExp) => page.getByRole('status').filter({ hasText: text }).first().waitFor();
  const sendButton = () => page.getByRole('button', { name: /^Acheter/ });
  const confirmButton = () => page.getByRole('button', { name: "Confirmer l'envoi" });
  const sendOrder = async () => {
    await sendButton().click();
    await confirmButton().waitFor();
    await page.waitForTimeout(CONFIRM_DELAY_MS);
    await confirmButton().click();
  };
  const pendingOrders = () => page.locator('section', { has: page.getByRole('heading', { name: 'Ordres en attente' }) });

  async function preparePlan(): Promise<void> {
    await page.goto(url);
    await page.getByRole('button', { name: /^Valeur :/ }).click();
    await page.getByRole('combobox', { name: 'Ticker, nom ou ISIN de la valeur' }).fill('NVDA');
    await page.getByRole('option', { name: /^NVDA\b/ }).click();
    await page.getByRole('button', { name: 'Achat', exact: true }).click();
    await page.getByLabel("Ordre avec stop et objectif (outil sur le graphique)").check();
    // A new order has no size of its own.
    await page.getByRole('radiogroup', { name: 'Risque' }).getByRole('radio').nth(1).click();
  }

  beforeAll(async () => {
    if (!existsSync(`${WEB_ROOT}/index.html`)) throw new Error(`Interface absente de ${WEB_ROOT} : lance npm run build.`);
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
    expect(await page.getByRole('dialog', { name: 'Ordre' }).isVisible()).toBe(false);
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
    await status(/^Achat envoyé/);
    expect(sent).toHaveLength(1);
    expect(broker.calls).toHaveLength(1);
  });

  it('moves the stop of a sent order, then cancels the order from the ticket', async () => {
    await startEngine();
    await preparePlan();
    // Just over the stop, itself under the last low: closer to the market, the bar under way during the American session
    // has already traded there, and the entry fills at once.
    const plan = page.getByRole('dialog', { name: 'Ordre' });
    const entry = plan.getByLabel('Entrée', { exact: true });
    await entry.fill((Number((await plan.getByLabel('Stop', { exact: true }).inputValue()).replace(',', '.')) + 0.3).toFixed(2).replace('.', ','));
    await entry.press('Enter');
    await sendOrder();
    await status(/^Achat envoyé/);
    // Confirmed, the order's window closed: the chart's buy button opens it again on the order sent.
    await page.getByRole('button', { name: 'Achat', exact: true }).click();

    const stopPrice = pendingOrders().getByLabel('Prix stop');
    // Ten cents lower: the risk stays within the 1 % a trade, whatever the stop the plan was posed with.
    const newStop = (Number((await stopPrice.inputValue()).replace(',', '.')) - 0.1).toFixed(2).replace('.', ',');
    await stopPrice.fill(newStop);
    await pendingOrders().getByRole('button', { name: 'Appliquer' }).click();
    await pendingOrders().getByText(`Le stop passe à ${newStop}.`).waitFor();
    expect(broker.account().orders.find((o) => o.ownedByDesk && o.role === 'stop')?.price).toBe(Number(newStop.replace(',', '.')));

    await pendingOrders().getByRole('listitem').filter({ hasText: 'Achat' }).getByRole('button', { name: 'Annuler' }).click();
    // Asked first: the entry, its account, and its stop and target going with it.
    const asked = page.getByRole('dialog', { name: "Supprimer l'ordre" });
    await asked.getByText('Son stop et son objectif partent avec elle.').waitFor();
    await asked.getByRole('button', { name: "Supprimer l'ordre" }).click();
    // The stock's last order gone, its confirmation stays where the section was.
    await pendingOrders().getByText('Ordre annulé.').waitFor();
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

    await status(/l'ordre est peut-être parti/);
    await page.getByRole('button', { name: 'Renvoyer le même ordre' }).click();
    await status(/déjà enregistré, pas de doublon/);
    expect(sent.map((order) => order.clientOrderId)).toEqual([sent[0]!.clientOrderId, sent[0]!.clientOrderId]);
    expect(broker.calls).toHaveLength(1);
    expect(decisions()).toHaveLength(1);
  });

  it('resends after a broker failure', async () => {
    await startEngine({ failures: 1 });
    await preparePlan();
    await sendOrder();

    await status(/Le courtier n'a pas confirmé l'ordre \(connexion perdue\)/);
    await page.getByRole('button', { name: 'Renvoyer le même ordre' }).click();
    await status(sentAs(1));
    expect(broker.calls).toEqual([sent[0]!.clientOrderId, sent[0]!.clientOrderId]);
  });

  it('keeps an unconfirmed order across a reload, on its chart, until it is resent', async () => {
    await startEngine();
    await page.route(ORDERS_PATH, (route) => route.abort('connectionreset'), { times: 1 });
    await preparePlan();
    await sendOrder();
    await status(/l'ordre est peut-être parti/);

    await page.reload();
    await status(/Envoi interrompu avant la réponse du moteur/);
    await page.getByRole('button', { name: /^Valeur : NVDA,/ }).waitFor();
    await page.getByRole('button', { name: 'Renvoyer le même ordre' }).click();

    await status(sentAs(1));
    expect(sent.map((order) => order.clientOrderId)).toEqual([sent[0]!.clientOrderId, sent[0]!.clientOrderId]);
    await page.reload();
    await page.getByRole('button', { name: 'Achat', exact: true }).waitFor();
  });

  it('shows a disconnected broker and blocks the order until the link is back, on an IBKR account', async () => {
    await startIbkr();
    broker.offline = true;
    await preparePlan();

    await page.getByRole('alert').filter({ hasText: 'IBKR déconnecté' }).waitFor();
    await status(/^IBKR est déconnecté : envoi impossible/);
    expect(await sendButton().isDisabled()).toBe(true);
    // The caution's button opens the account in use again, as the account menu does.
    const switched = page.waitForRequest((request) => request.url().endsWith('/api/account/switch') && request.method() === 'POST');
    await page.getByRole('alert').filter({ hasText: 'IBKR déconnecté' }).getByRole('button', { name: /^Reconnecter le / }).click();
    await switched;
  });

  it('shows an unreachable engine', async () => {
    await startEngine();
    await page.goto(url);
    await page.getByRole('button', { name: 'Achat', exact: true }).waitFor();
    // An engine that stops drops its open streams; close() alone would wait for them.
    const stopped = app.close();
    app.server.closeAllConnections();
    await stopped;

    await page.getByRole('alert').filter({ hasText: 'Moteur injoignable' }).waitFor();
  });

  it('keeps a drawing across a reload, and deletes it with Backspace', async () => {
    await startEngine();
    const saved = () => db.prepare('SELECT symbol, tool FROM chart_drawing').all();
    const until = async (done: () => boolean) => {
      for (let tries = 0; !done() && tries < 50; tries += 1) await page.waitForTimeout(100);
    };
    await page.goto(url);
    await page.getByRole('button', { name: 'Achat', exact: true }).waitFor();
    const chartBox = (await page.locator('main').boundingBox())!;
    const spot = { x: chartBox.x + chartBox.width * 0.4, y: chartBox.y + chartBox.height * 0.35 };

    await page.getByRole('button', { name: 'Lignes : tous les outils' }).click();
    await page.getByRole('menuitemradio', { name: 'Ligne horizontale' }).click();
    await page.mouse.click(spot.x, spot.y);
    await until(() => saved().length === 1);
    expect(saved()).toEqual([{ symbol: 'AAPL', tool: 'horizontalStraightLine' }]);

    await page.reload();
    await page.getByRole('button', { name: 'Achat', exact: true }).waitFor();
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
    await page.getByRole('radio', { name: 'Règles' }).click();
    const dayLoss = page.getByRole('listitem').filter({ hasText: 'Perte du jour' });

    await dayLoss.getByRole('button', { name: 'Modifier' }).click();
    await dayLoss.getByLabel('Nouvelle valeur').fill('2,5');
    await dayLoss.getByRole('button', { name: 'Enregistrer' }).click();
    await dayLoss.getByText('Écris pourquoi tu changes cette limite.').waitFor();
    await dayLoss.getByLabel('Pourquoi tu la changes').fill('Compte démo, positions anciennes sans stop');
    await dayLoss.getByRole('button', { name: 'Enregistrer' }).click();

    await dayLoss.getByText(/^2,5\s%$/).waitFor();
    // The history, folded at the foot of the page.
    await page.getByRole('heading', { name: 'Historique des changements (1)' }).click();
    await page.getByRole('cell', { name: 'Compte démo, positions anciennes sans stop' }).waitFor();
    expect(db.prepare("SELECT kind, value, reason FROM risk_limit_change WHERE kind = 'DAY_LOSS_PCT'").all()).toEqual([
      { kind: 'DAY_LOSS_PCT', value: 2.5, reason: 'Compte démo, positions anciennes sans stop' },
    ]);
  });

  it('lets an order go while a trade placed elsewhere has no thesis, listed as any other, on an IBKR account', async () => {
    await startIbkr();
    createExecutionStore(db).record([
      { execId: 'tws-1', permId: 7, orderRef: null, symbol: 'TTE', currency: 'EUR', side: 'BUY', qty: 10, price: 58, executedAt: Date.now() - 120_000, fxToBase: 1, commission: 3 },
      { execId: 'tws-2', permId: 8, orderRef: null, symbol: 'TTE', currency: 'EUR', side: 'SELL', qty: 10, price: 61, executedAt: Date.now() - 60_000, fxToBase: 1, commission: 3 },
    ]);
    await preparePlan();
    await page.getByRole('status').filter({ hasText: /En envoyant, tu acceptes de perdre/ }).waitFor();
    expect(await sendButton().isDisabled()).toBe(false);

    await page.getByRole('radio', { name: 'Trades' }).click();
    // Listed as any other, with no thesis asked; its setup set here afterwards, a mistake ticked once closed.
    await page.getByRole('row').filter({ hasText: 'TTE' }).first().waitFor();
    await page.getByRole('combobox', { name: 'Setup du trade TTE' }).selectOption({ label: 'Pullback' });
    await page.getByRole('button', { name: 'Erreurs du trade TTE' }).click();
    await page.getByRole('checkbox', { name: 'FOMO' }).check();
    const tags = () => db.prepare('SELECT setup, mistakes FROM trade_tag WHERE trade_id = ?').get('tws-1');
    await expect.poll(tags).toEqual({ setup: 'pullback', mistakes: '["fomo"]' });
  });

  it('forgets an abandoned send', async () => {
    await startEngine();
    await page.route(ORDERS_PATH, (route) => route.abort('connectionreset'), { times: 1 });
    await preparePlan();
    await sendOrder();
    await status(/l'ordre est peut-être parti/);

    await page.getByRole('button', { name: 'Abandonner cet envoi' }).click();
    // Nothing left to resend, the window confirmed shut stays shut.
    await page.getByRole('dialog', { name: 'Ordre' }).waitFor({ state: 'hidden' });
    await page.reload();
    await page.getByRole('button', { name: 'Achat', exact: true }).waitFor();
    expect(decisions()).toEqual([]);
  });
});
