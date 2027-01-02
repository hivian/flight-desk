import { beforeEach, describe, expect, it } from 'vitest';
import { accountChoice, type AccountChoice, type Bar, type OrderPlaced, type OrderRequest, type AccountHistory, type FlexStatus, type SymbolMatch, type TradeSummary, type TradeFill, type TradingRule, type WatchlistsState, type Drawing, type DrawingSet } from '../../shared/schemas.ts';
import { API, STREAM_EVENT } from '../../shared/api.ts';
import { IbkrDouble } from './testing/ibkr-double.ts';
import type { BrokerExecution, BrokerGateway } from './broker/gateway.ts';
import { DEFAULT_LIMIT_CONFIG } from './trading/limit-store.ts';
import { openDatabase, type Db } from './db/database.ts';
import { buildServer } from './server.ts';
import { createDesk } from './desk.ts';
import { airbusOrder, ScriptedBroker, shownOn, SIMULATED_NOW, SimulationDouble } from './test-fixtures.ts';
import { createExecutionStore } from './trades/execution-store.ts';
import { createDecisionStore } from './trading/decision-store.ts';
import { createWatchlistStore } from './watchlist/watchlists-store.ts';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDeskAuth, setDeskPassword } from './settings/desk-auth.ts';

let db: Db;
let gateway: IbkrDouble;
let app: ReturnType<typeof buildServer>;

const serverOn = (broker: BrokerGateway, journal: Db) =>
  buildServer({
    ...createDesk(journal, broker, () => SIMULATED_NOW + 60_000),
    allowedHosts: new Set(['localhost']),
    logger: false,
  });

beforeEach(() => {
  db = openDatabase(':memory:');
  // Followed from the start: the fills the tests record are the desk's, not an older history.
  gateway = new IbkrDouble({ now: () => SIMULATED_NOW, tickMs: 0 });
  app = serverOn(gateway, db);
  return () => app.close();
});

describe('closing', () => {
  it('cuts the open streams instead of waiting for the page to drop them', async () => {
    await app.listen({ host: '127.0.0.1', port: 0 });
    const { port } = app.server.address() as { port: number };
    const stream = await fetch(`http://localhost:${port}${API.liveStream}`);
    expect(stream.status).toBe(200);
    const closed = await Promise.race([app.close().then(() => 'closed'), new Promise((resolve) => setTimeout(resolve, 2000, 'stuck'))]);
    expect(closed).toBe('closed');
  });
});

describe('live stream', () => {
  it('says at once that the engine is there, for the page to notice its silence', async () => {
    await app.listen({ host: '127.0.0.1', port: 0 });
    const { port } = app.server.address() as { port: number };
    const stream = (await fetch(`http://localhost:${port}${API.liveStream}`)).body!.getReader();
    let told = '';
    while (!told.includes(`event: ${STREAM_EVENT.beat}\n`)) told += new TextDecoder().decode((await stream.read()).value);
    await stream.cancel();
  });
});

describe('live quotes', () => {
  it('quotes the chart and the list a page shows while its stream is open, and a stock added to that list', async () => {
    const quoted: string[][] = [];
    const broker = Object.assign(new IbkrDouble({ now: () => SIMULATED_NOW, tickMs: 0 }), { quoteOnly: (symbols: ReadonlySet<string>) => quoted.push([...symbols].sort()) });
    const lists = createWatchlistStore(db);
    lists.seed('Semiconductors', [{ symbol: 'MSFT', currency: 'USD', primaryExchange: 'NASDAQ' }]);
    const id = lists.all()[0]!.id;
    const server = serverOn(broker, db);
    await server.listen({ host: '127.0.0.1', port: 0 });
    const { port } = server.server.address() as { port: number };
    const quotedNow = () => quoted.at(-1)?.join() ?? '';
    // Always quoted: the stocks held and those with an order waiting.
    const held = 'AAPL,AIR,NVDA,SAN';
    const until = async (check: () => boolean) => {
      for (let i = 0; i < 100 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 20));
      expect(check()).toBe(true);
    };
    try {
      expect(quotedNow()).toBe(held);
      const page = new AbortController();
      await fetch(`http://localhost:${port}${API.liveStream}?symbol=TTE&period=5m&list=${id}`, { signal: page.signal });
      await until(() => quotedNow() === 'AAPL,AIR,MSFT,NVDA,SAN,TTE');
      await server.inject({ method: 'POST', url: `${API.watchlists}/${id}/items`, payload: { symbol: 'MC', currency: 'EUR', exchange: 'Euronext' } });
      expect(quotedNow()).toBe('AAPL,AIR,MC,MSFT,NVDA,SAN,TTE');
      page.abort();
      await until(() => quotedNow() === held);
    } finally {
      await server.close();
    }
  });
});

const post = (payload: OrderRequest, server = app) => server.inject({ method: 'POST', url: API.orders, payload });
const count = (table: string) => (db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;

describe('GET /api/bars', () => {
  it('returns bars in ascending time, ending at the current price', async () => {
    const response = await app.inject(`${API.bars}?symbol=AIR&period=5m`);
    const bars = response.json<Bar[]>();
    expect(response.statusCode).toBe(200);
    expect(bars.length).toBeGreaterThan(1);
    expect(bars.every((bar, i) => i === 0 || bar.time > bars[i - 1]!.time)).toBe(true);
    expect(bars.at(-1)!.close).toBe(gateway.lastPrice('AIR'));
  });

  it('pages older bars before a timestamp', async () => {
    const latest = (await app.inject(`${API.bars}?symbol=AIR&period=5m`)).json<Bar[]>();
    const older = (await app.inject(`${API.bars}?symbol=AIR&period=5m&to=${latest[0]!.time}`)).json<Bar[]>();
    expect(older.at(-1)!.time).toBeLessThan(latest[0]!.time);
  });

  it('serves an interval of the trader’s own, and rejects what is none', async () => {
    expect((await app.inject(`${API.bars}?symbol=AIR&period=45m`)).statusCode).toBe(200);
    for (const period of ['0m', '24h', '45x', '1.5h', '']) expect((await app.inject(`${API.bars}?symbol=AIR&period=${period}`)).statusCode).toBe(400);
  });
});

describe('watchlists', () => {
  const lists = async () => (await app.inject(API.watchlists)).json<WatchlistsState>();
  const firstList = async () => {
    createWatchlistStore(db).seed('Main list', [{ symbol: 'AIR', currency: 'EUR', primaryExchange: 'Euronext' }]);
    return (await lists()).watchlists[0]!.id;
  };

  it('takes the Flex query and token, fetches the account history at once, and never sends the token back', async () => {
    const token = 'A1B2C3D4E5F6G7H8I9J0';
    const answers = [
      '<FlexStatementResponse><Status>Success</Status><ReferenceCode>7</ReferenceCode></FlexStatementResponse>',
      '<FlexQueryResponse><EquitySummaryByReportDateInBase reportDate="20261105" total="50000" /></FlexQueryResponse>',
    ];
    const flexApp = buildServer({
      ...createDesk(openDatabase(':memory:'), gateway, () => SIMULATED_NOW, { fetchFlex: async () => answers.shift()! }),
      allowedHosts: new Set(['localhost']),
      logger: false,
    });
    expect((await flexApp.inject({ method: 'PUT', url: API.flexSettings, payload: { queryId: '123456' } })).statusCode).toBe(400);
    const saved = await flexApp.inject({ method: 'PUT', url: API.flexSettings, payload: { queryId: '123456', token } });
    expect(saved.json<FlexStatus>()).toMatchObject({ configured: true, error: null });
    const history = await flexApp.inject(API.accountHistory);
    expect(history.json<AccountHistory>().days).toEqual([{ day: '2026-11-05', nav: 50_000, flows: 0, other: 0 }]);
    expect(saved.body + history.body).not.toContain(token);
    await flexApp.close();
  });

  it('finds a stock by name, follows it when added to a list, and lets it go once in no list', async () => {
    const id = await firstList();
    const found = (await app.inject(`${API.symbols}?q=lvmh`)).json<SymbolMatch[]>();
    expect(found).toEqual([{ symbol: 'MC', name: 'LVMH', currency: 'EUR', exchange: 'Euronext' }]);
    expect((await app.inject(`${API.symbols}?q=nl0000235190`)).json<SymbolMatch[]>().map((m) => m.symbol)).toEqual(['AIR']);
    // Without a fundamentals store, the chart's fundamentals say why they are missing.
    expect((await app.inject(`${API.fundamentals}?symbol=AIR`)).statusCode).toBe(404);
    expect((await app.inject(`${API.symbols}?q=DK0062498333`)).json<SymbolMatch[]>()).toEqual([]);

    const added = await app.inject({ method: 'POST', url: `${API.watchlists}/${id}/items`, payload: { symbol: 'MC', currency: 'EUR', exchange: 'Euronext' } });
    expect(added.statusCode).toBe(201);
    expect(added.json<WatchlistsState>().watchlists[0]!.symbols).toEqual(['AIR', 'MC']);
    expect(added.json<WatchlistsState>().instruments.map((i) => i.symbol)).toContain('MC');

    const removed = await app.inject({ method: 'DELETE', url: `${API.watchlists}/${id}/items/MC` });
    expect(removed.json<WatchlistsState>().watchlists[0]!.symbols).toEqual(['AIR']);
    expect(gateway.instruments().map((i) => i.symbol)).not.toContain('MC');
  });

  it('creates, renames, reorders and deletes lists, keeping at least one', async () => {
    const id = await firstList();
    await app.inject({ method: 'POST', url: `${API.watchlists}/${id}/items`, payload: { symbol: 'AAPL', currency: 'USD', exchange: 'NASDAQ' } });
    const reordered = await app.inject({ method: 'PUT', url: `${API.watchlists}/${id}/items`, payload: { rows: ['AAPL', 'AIR'] } });
    expect(reordered.json<WatchlistsState>().watchlists[0]!.symbols).toEqual(['AAPL', 'AIR']);
    expect((await app.inject({ method: 'PUT', url: `${API.watchlists}/${id}/items`, payload: { rows: ['AAPL'] } })).statusCode).toBe(409);

    const sectioned = (await app.inject({ method: 'POST', url: `${API.watchlists}/${id}/sections`, payload: { title: 'US' } })).json<WatchlistsState>();
    const section = sectioned.watchlists[0]!.rows.find((row) => row.kind === 'section');
    expect(section).toMatchObject({ kind: 'section', title: 'US' });
    const sectionId = section?.kind === 'section' ? section.id : '';
    const moved = await app.inject({ method: 'PUT', url: `${API.watchlists}/${id}/items`, payload: { rows: [`section:${sectionId}`, 'AAPL', 'AIR'] } });
    expect(moved.json<WatchlistsState>().watchlists[0]!.rows[0]).toMatchObject({ kind: 'section' });
    expect((await app.inject({ method: 'PATCH', url: `${API.watchlists}/${id}/sections/${sectionId}`, payload: { title: '' } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'DELETE', url: `${API.watchlists}/${id}/sections/${sectionId}` })).json<WatchlistsState>().watchlists[0]!.rows).toHaveLength(2);
    expect((await app.inject({ method: 'DELETE', url: `${API.watchlists}/${id}/sections/${sectionId}` })).statusCode).toBe(404);

    const created = (await app.inject({ method: 'POST', url: API.watchlists, payload: { name: 'Europe' } })).json<WatchlistsState>();
    const europe = created.watchlists[1]!.id;
    await app.inject({ method: 'PATCH', url: `${API.watchlists}/${europe}`, payload: { name: 'Zone euro' } });
    expect((await lists()).watchlists.map((l) => l.name)).toEqual(['Main list', 'Zone euro']);
    expect((await app.inject({ method: 'POST', url: API.watchlists, payload: { name: ' ' } })).statusCode).toBe(400);

    expect((await app.inject({ method: 'DELETE', url: `${API.watchlists}/${europe}` })).statusCode).toBe(200);
    expect((await app.inject({ method: 'DELETE', url: `${API.watchlists}/${id}` })).statusCode).toBe(409);
  });

  it('keeps following a stock with a position, and refuses a second listing under a followed ticker', async () => {
    const id = await firstList();
    await app.inject({ method: 'POST', url: `${API.watchlists}/${id}/items`, payload: { symbol: 'AAPL', currency: 'USD', exchange: 'NASDAQ' } });
    await app.inject({ method: 'DELETE', url: `${API.watchlists}/${id}/items/AAPL` });
    expect(gateway.instruments().map((i) => i.symbol)).toContain('AAPL');
    const otherAir = { symbol: 'AIR', currency: 'USD', exchange: 'NYSE' };
    expect((await app.inject({ method: 'POST', url: `${API.watchlists}/${id}/items`, payload: otherAir })).statusCode).toBe(409);
  });
});

describe('POST /api/orders', () => {
  it('places an order that respects every limit and records the decision', async () => {
    const response = await post(airbusOrder());
    expect(response.statusCode).toBe(200);
    expect(response.json<OrderPlaced>()).toMatchObject({ brokerOrderId: 'SIM-1-AIR', replayed: false });
    expect([count('trade_decision'), count('order_outcome')]).toEqual([1, 1]);
  });

  it('replays a retried submission instead of placing a second order', async () => {
    const first = airbusOrder();
    await post(first);
    const retry = await post(first);
    expect(retry.statusCode).toBe(200);
    expect(retry.json<OrderPlaced>()).toMatchObject({ brokerOrderId: 'SIM-1-AIR', replayed: true });
    expect([count('trade_decision'), count('order_outcome')]).toEqual([1, 1]);
  });

  it('refuses to reuse a submission key for a different order', async () => {
    const first = airbusOrder();
    await post(first);
    expect((await post({ ...first, qty: 41 })).statusCode).toBe(422);
  });

  it('refuses a submission key reused with other acknowledgements', async () => {
    const oversized = airbusOrder({ qty: 80, acknowledgedBreaches: ['POSITION_PCT'] });
    await post(oversized);
    expect((await post({ ...oversized, acknowledgedBreaches: ['POSITION_PCT', 'TRADES_PER_DAY'] })).statusCode).toBe(422);
  });

  it('sends an order past a limit, its breach kept with it: the limits only warn', async () => {
    const sent = await post(airbusOrder({ qty: 80 }));
    expect(sent.statusCode).toBe(200);
    expect(sent.json<OrderPlaced>().checks.find((c) => c.kind === 'POSITION_PCT')?.state).toBe('breached');
    expect(count('trade_decision')).toBe(1);
  });

  it('rejects a price off the tick grid', async () => {
    const response = await post(airbusOrder({ entry: 152.01 }));
    expect(response.statusCode).toBe(400);
    expect(response.json().error).toBe("The entry is not on the tick size (0.02).");
  });

  it('rejects an incoherent plan with a readable message', async () => {
    const response = await post(airbusOrder({ stop: 155 }));
    expect(response.statusCode).toBe(400);
    expect(response.json().error).toBe("The stop must be below the entry.");
  });

  it('answers in French when the decision is incomplete', async () => {
    const response = await post(airbusOrder({ decision: { thesis: 'ok', invalidation: 'Back below 149' } }));
    expect(response.statusCode).toBe(400);
    expect(response.json().error).toBe('Write why you take this trade.');
  });
});

// What only an IBKR account has, the Simulation being a cash account in dollars: a base in euros, the rates to it, the
// margin. The double's account: 48,250 € of NAV, USD at 0.92 €, a margin cushion of 71 %.
describe('an IBKR account in euros, on margin', () => {
  const riskOf = (placed: OrderPlaced) => placed.checks.find((c) => c.kind === 'TRADE_RISK_PCT')!.measured;

  it('measures a Paris order in euros against the NAV in euros', async () => {
    const sent = await post(airbusOrder());
    expect(sent.statusCode).toBe(200);
    // 40 shares, 3 € each to the stop.
    expect(riskOf(sent.json<OrderPlaced>())).toBeCloseTo(((40 * 3) / 48_250) * 100, 6);
  });

  it('converts a US order to euros at the account’s rate before measuring it', async () => {
    const sent = await post(airbusOrder({ symbol: 'AAPL', entry: 180, stop: 177, target: 190 }));
    expect(sent.statusCode).toBe(200);
    // 40 shares, 3 $ each to the stop, a dollar at 0.92 €.
    expect(riskOf(sent.json<OrderPlaced>())).toBeCloseTo(((40 * 3 * 0.92) / 48_250) * 100, 6);
  });

  it('measures the margin cushion IBKR gives, and keeps its breach with the order sent', async () => {
    const cushion = (placed: OrderPlaced) => placed.checks.find((c) => c.kind === 'MARGIN_CUSHION_PCT')!;
    expect(cushion((await post(airbusOrder())).json<OrderPlaced>())).toMatchObject({ measured: 71, state: 'ok' });
    const base = gateway.account.bind(gateway);
    Object.assign(gateway, { account: () => ({ ...base(), marginCushion: 0.15 }) });
    const thin = await post(airbusOrder());
    expect(thin.statusCode).toBe(200);
    expect(cushion(thin.json<OrderPlaced>())).toMatchObject({ measured: 15, state: 'breached' });
    expect(count('trade_decision')).toBe(2);
  });
});

describe('POST /api/orders when things go wrong', () => {
  it('answers 503 with resend guidance when the broker fails, then places the resent order once', async () => {
    const broker = new ScriptedBroker({ failures: 1 });
    const server = serverOn(broker, db);
    const order = airbusOrder();

    const failed = await post(order, server);
    expect(failed.statusCode).toBe(503);
    expect(failed.json().error).toBe(
      "The broker did not confirm the order (connection lost). It may have been sent: resend the same order, it will not be placed twice.",
    );
    const resent = await post(order, server);
    expect(resent.statusCode).toBe(200);
    expect(resent.json<OrderPlaced>()).toMatchObject({ brokerOrderId: 'SIM-1-AIR', replayed: false });
    expect(broker.calls).toEqual([order.clientOrderId, order.clientOrderId]);
    expect(db.prepare('SELECT status FROM order_outcome ORDER BY id').all()).toEqual([{ status: 'failed' }, { status: 'placed' }]);
    await server.close();
  });

  it('records one decision and one order when a resend arrives while the first send is still at the broker', async () => {
    const broker = new ScriptedBroker({ delayMs: 50 });
    const server = serverOn(broker, db);
    const order = airbusOrder();

    const [first, resend] = await Promise.all([post(order, server), post(order, server)]);
    expect([first.statusCode, resend.statusCode]).toEqual([200, 200]);
    expect(resend.json<OrderPlaced>().brokerOrderId).toBe(first.json<OrderPlaced>().brokerOrderId);
    expect(count('trade_decision')).toBe(1);
    await server.close();
  });

  it('replays an order placed before an engine restart without asking the broker again', async () => {
    const order = airbusOrder();
    await post(order);
    await app.close();
    const broker = new ScriptedBroker();
    const restarted = serverOn(broker, db);

    const replay = await post(order, restarted);
    expect(replay.json<OrderPlaced>()).toMatchObject({ brokerOrderId: 'SIM-1-AIR', replayed: true });
    expect(broker.calls).toEqual([]);
    await restarted.close();
  });
});

describe('/api/limits', () => {
  const change = (payload: object) => app.inject({ method: 'PUT', url: API.limits, payload });

  it('serves the engine defaults until the trader changes one, with a reason the journal keeps', async () => {
    expect((await app.inject(API.limits)).json().limits).toEqual(DEFAULT_LIMIT_CONFIG.limits);

    const changed = await change({ kind: 'TRADES_PER_DAY', value: 1, reason: 'One idea a day this week' });
    expect(changed.json().limits.TRADES_PER_DAY).toBe(1);
    expect((await app.inject(API.limitChanges)).json()).toEqual([
      { kind: 'TRADES_PER_DAY', value: 1, reason: 'One idea a day this week', at: SIMULATED_NOW + 60_000 },
    ]);
    expect(() => db.prepare('DELETE FROM risk_limit_change').run()).toThrow('insert-only');
  });

  it('checks the next order against the changed limit', async () => {
    await change({ kind: 'TRADES_PER_DAY', value: 1, reason: 'One idea a day this week' });
    expect((await post(airbusOrder())).statusCode).toBe(200);
    // Small enough for the stock's share to stay under its limit with the first one waiting.
    const second = (await post(airbusOrder({ qty: 10 }))).json<OrderPlaced>();
    expect(second.checks.find((c) => c.kind === 'TRADES_PER_DAY')?.state).toBe('breached');
  });

  it('turns the day lock on with a reason the journal keeps: past the day, a new entry is refused, an exit and a cancel go; the month of observation lifts it', async () => {
    const simple = (order: object) => app.inject({ method: 'POST', url: API.orders, payload: { kind: 'simple', clientOrderId: crypto.randomUUID(), mode: 'paper', ...order } });
    await change({ kind: 'TRADES_PER_DAY', value: 1, reason: 'One idea a day this week' });
    // Off by default: the day's one trade done, another still leaves, a warning.
    expect((await app.inject(API.limits)).json().dayLock).toBe(false);
    expect((await post(airbusOrder())).statusCode).toBe(200);
    expect((await post(airbusOrder({ qty: 10 }))).statusCode).toBe(200);

    expect((await change({ kind: 'DAY_LOCK', value: 1, reason: 'I stop when the day is done' })).json().dayLock).toBe(true);
    expect((await app.inject(API.limitChanges)).json()[0]).toEqual({ kind: 'DAY_LOCK', value: 1, reason: 'I stop when the day is done', at: SIMULATED_NOW + 60_000 });
    const refused = await post(airbusOrder({ qty: 10 }));
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toMatch(/^Day lock \(limit of 1 trade a day reached\): no new entry order before midnight/);
    // An order alone that adds to the long of AIR is an entry too; one that buys back the short of SAN is an exit.
    expect((await simple({ symbol: 'AIR', action: 'BUY', orderType: 'LMT', price: 150, qty: 10 })).statusCode).toBe(409);
    expect((await simple({ symbol: 'SAN', action: 'BUY', orderType: 'LMT', price: 88, qty: 30 })).statusCode).toBe(200);
    const working = gateway.account().orders.find((o) => o.ownedByDesk && o.symbol === 'AIR' && o.role === 'entry')!;
    expect((await app.inject({ method: 'DELETE', url: `${API.orders}/${working.id}`, headers: shownOn('paper') })).statusCode).toBe(204);

    expect((await app.inject({ method: 'POST', url: API.observation, payload: { days: 30 } })).statusCode).toBe(200);
    expect((await post(airbusOrder({ qty: 10 }))).statusCode).toBe(200);
  });

  it('counts the day’s loss from the desk’s midnight: the lock lifts then, though IBKR’s daily still holds a US stock’s loss', async () => {
    // IBKR keeps a US stock's day until near 6 a.m. in Paris: its daily still says −1 000 past midnight.
    const broker = new (class extends IbkrDouble {
      override account() {
        return { ...super.account(), dayPnl: -1_000 };
      }
    })({ now: () => SIMULATED_NOW, tickMs: 0 });
    let now = SIMULATED_NOW + 7 * 3_600_000;
    const server = buildServer({ ...createDesk(db, broker, () => now), allowedHosts: new Set(['localhost']), logger: false });
    try {
      await server.inject({ method: 'PUT', url: API.limits, payload: { kind: 'DAY_LOCK', value: 1, reason: 'I stop when the day is done' } });
      // 23:00 in Paris: 2,1 % of the capital lost, past the 1,5 % limit.
      const refused = await post(airbusOrder(), server);
      expect(refused.statusCode).toBe(409);
      expect(refused.json().error).toMatch(/^Day lock \(day loss of 2\.07%/);
      now += 2 * 3_600_000;
      expect((await post(airbusOrder(), server)).statusCode).toBe(200);
    } finally {
      await server.close();
    }
  });

  it('refuses a change without a reason or a value that makes no sense', async () => {
    const noReason = await change({ kind: 'DAY_LOSS_PCT', value: 2, reason: '' });
    expect(noReason.statusCode).toBe(400);
    expect(noReason.json().error).toBe('Write why you change this limit.');
    expect((await change({ kind: 'TRADES_PER_DAY', value: 1.5, reason: 'Value test' })).statusCode).toBe(400);
    expect((await change({ kind: 'DAY_LOSS_PCT', value: -1, reason: 'Value test' })).statusCode).toBe(400);
    expect((await change({ kind: 'NOTHING', value: 1, reason: 'Value test' })).statusCode).toBe(400);
    // The lock is on or off; a limit never zero.
    expect((await change({ kind: 'DAY_LOCK', value: 2, reason: 'Value test' })).statusCode).toBe(400);
    expect((await change({ kind: 'DAY_LOCK', value: 0, reason: '' })).json().error).toBe('Write why you change this limit.');
    expect((await change({ kind: 'DAY_LOSS_PCT', value: 0, reason: 'Value test' })).statusCode).toBe(400);
    expect(() => db.prepare("INSERT INTO risk_limit_change (kind, value, reason, at) VALUES ('DAY_LOSS_PCT', 0, 'x', 0)").run()).toThrow(/CHECK/);
  });
});

describe('changing pending orders', () => {
  const legs = () => gateway.account().orders.filter((o) => o.id.startsWith('SIM-1-AIR'));
  const changes = () => db.prepare('SELECT order_id AS id, change, price_after AS price, error FROM order_change ORDER BY id').all();
  const cancel = (id: string, server = app) => server.inject({ method: 'DELETE', url: `${API.orders}/${id}`, headers: shownOn('paper') });
  const reprice = (id: string, price: number) => app.inject({ method: 'PATCH', url: `${API.orders}/${id}`, headers: shownOn('paper'), payload: { price } });

  it('cancels a bracket the desk sent, its stop and target with it, and writes it down', async () => {
    await post(airbusOrder());
    expect(legs().map((o) => o.role)).toEqual(['entry', 'target', 'stop']);

    expect((await cancel('SIM-1-AIR-entry')).statusCode).toBe(204);
    expect(legs()).toEqual([]);
    expect(changes()).toEqual([{ id: 'SIM-1-AIR-entry', change: 'cancel', price: null, error: null }]);
  });

  it('moves a stop on the tick grid and refuses a price off it', async () => {
    await post(airbusOrder());

    expect((await reprice('SIM-1-AIR-stop', 150)).statusCode).toBe(204);
    expect(legs().find((o) => o.role === 'stop')?.price).toBe(150);
    const offTick = await reprice('SIM-1-AIR-stop', 150.01);
    expect(offTick.statusCode).toBe(400);
    expect(offTick.json().error).toBe("This price is not on the tick size (0.02).");
    expect(changes()).toEqual([{ id: 'SIM-1-AIR-stop', change: 'price', price: 150, error: null }]);
  });

  it('leaves alone the orders sent from elsewhere and answers for an order that is gone', async () => {
    const fromTws = await cancel('SIM-AAPL-STOP');
    expect(fromTws.statusCode).toBe(403);
    expect(fromTws.json().error).toBe('Order placed outside the desk: change it where it was placed (TWS, mobile, TradingView).');
    expect((await reprice('SIM-AAPL-STOP', 179)).statusCode).toBe(403);
    expect((await cancel('SIM-404')).statusCode).toBe(404);
    expect(changes()).toEqual([]);
  });

  it('writes down a change the broker refused', async () => {
    class RefusingBroker extends ScriptedBroker {
      override async cancelOrder(): Promise<void> {
        throw new Error('10148 OrderId 3 that needs to be cancelled cannot be cancelled');
      }
    }
    const server = serverOn(new RefusingBroker(), db);
    await post(airbusOrder(), server);

    const refused = await cancel('SIM-1-AIR-entry', server);
    expect(refused.statusCode).toBe(503);
    expect(changes()).toEqual([
      { id: 'SIM-1-AIR-entry', change: 'cancel', price: null, error: '10148 OrderId 3 that needs to be cancelled cannot be cancelled' },
    ]);
    await server.close();
  });
});

describe('GET /api/trades', () => {
  const fill = (execId: string, side: BrokerExecution['side'], price: number, orderRef: string | null): BrokerExecution => ({
    execId,
    permId: 1,
    orderRef,
    symbol: 'TTE',
    currency: 'EUR',
    side,
    qty: 40,
    price,
    executedAt: SIMULATED_NOW + execId.length * 1000,
    fxToBase: 1,
    commission: 2,
  });

  it('turns recorded fills into trades carrying the decision they were sent with, and their R', async () => {
    // TotalEnergies: the double's account holds no position in it.
    const order = airbusOrder({ symbol: 'TTE' });
    await post(order);
    createExecutionStore(db).record([fill('e1', 'BUY', 152, order.clientOrderId), fill('e1-exit', 'SELL', 158, null)]);

    const [trade] = (await app.inject(API.trades)).json<TradeSummary[]>();
    expect(trade).toMatchObject({
      symbol: 'TTE',
      side: 'LONG',
      qty: 40,
      entryPrice: 152,
      exitPrice: 158,
      pnl: 240 - 4,
      decision: { thesis: 'Weekly range breakout', stop: 149, target: 160 },
    });
    // Risk to the planned stop: (152 − 149) × 40 = 120
    expect(trade!.r).toBeCloseTo(236 / 120);
  });

  it('keeps the setup picked in the ticket with the decision, which a tag set afterwards does not replace, and tags the mistakes once closed', async () => {
    const order = airbusOrder({ symbol: 'TTE', decision: { setup: 'breakout' } });
    await post(order);
    expect(createDecisionStore(db).order(order.clientOrderId)?.decision).toEqual({ setup: 'breakout' });
    const tag = (payload: object, id = 'e1') => app.inject({ method: 'PATCH', url: `${API.trades}/${id}`, payload });
    createExecutionStore(db).record([fill('e1', 'BUY', 152, order.clientOrderId), fill('e1-exit', 'SELL', 158, null)]);
    expect((await app.inject(API.trades)).json<TradeSummary[]>()[0]).toMatchObject({ id: 'e1', setup: 'breakout', mistakes: [], decision: { setup: 'breakout' } });
    expect((await tag({ setup: 'pullback' })).json()).toEqual({ error: 'This trade keeps the setup picked in the ticket.' });
    expect((await tag({ mistakes: ['moved-stop', 'early-exit'] })).json()).toMatchObject({ id: 'e1', setup: 'breakout', mistakes: ['moved-stop', 'early-exit'] });
    expect((await tag({ mistakes: ['moved-stop'] })).json()).toMatchObject({ mistakes: ['moved-stop'] });
    expect((await tag({ mistakes: [] }, 'nope')).statusCode).toBe(404);
    expect((await tag({ mistakes: ['Not an id'] })).statusCode).toBe(400);
  });

  it("serves a stock's orders at their execution price, held or not", async () => {
    // Airbus: the double's account holds 30, bought 40 in one order filled in two pieces, then 10 sold.
    const air = (execId: string, permId: number, side: BrokerExecution['side'], qty: number, price: number) => ({ ...fill(execId, side, price, null), symbol: 'AIR', permId, qty });
    createExecutionStore(db).record([
      fill('e1', 'BUY', 152, null),
      fill('e1-exit', 'SELL', 158, null),
      air('a1', 7, 'BUY', 30, 150),
      air('a1b', 7, 'BUY', 10, 154),
      air('a1-out', 8, 'SELL', 10, 155),
    ]);
    const orders = async (symbol: string) => (await app.inject(`${API.tradeFills}?symbol=${symbol}`)).json<TradeFill[]>();

    expect(await orders('AIR')).toMatchObject([
      { action: 'BUY', qty: 40, price: 151 },
      { action: 'SELL', qty: 10, price: 155 },
    ]);
    // TotalEnergies: no longer held, its orders still shown.
    expect(await orders('TTE')).toMatchObject([
      { action: 'BUY', qty: 40, price: 152 },
      { action: 'SELL', qty: 40, price: 158 },
    ]);
    expect(await orders('MSFT')).toEqual([]);
  });
});

describe('/api/drawing-sets', () => {
  const level = { id: '5d2c1b0a-9e8f-4a7b-8c6d-3e2f1a0b9c8d', symbol: 'AIR', tool: 'horizontalStraightLine', points: [{ timestamp: SIMULATED_NOW, value: 150 }], text: null, name: 'Support' } as const;
  const sets = async () => (await app.inject(API.drawingSets)).json<DrawingSet[]>();

  it("saves a stock's drawings under a name, applies them again scaled on another stock, and removes the set", async () => {
    await app.inject({ method: 'PUT', url: `${API.drawings}/${level.id}`, payload: level });
    const saved = await app.inject({ method: 'POST', url: API.drawingSets, payload: { name: 'My levels', symbol: 'AIR', lastPrice: 150 } });
    expect(saved.statusCode, saved.body).toBe(201);
    expect(saved.json<DrawingSet>()).toMatchObject({ name: 'My levels', symbol: 'AIR', count: 1, lastPrice: 150 });
    // Saved again under the same name, in another case: replaced, not doubled. No drawing on the stock: refused.
    await app.inject({ method: 'POST', url: API.drawingSets, payload: { name: 'my levels', symbol: 'AIR', lastPrice: 150 } });
    expect(await sets()).toMatchObject([{ name: 'my levels', count: 1 }]);
    expect((await app.inject({ method: 'POST', url: API.drawingSets, payload: { name: 'Nothing', symbol: 'TTE', lastPrice: null } })).statusCode).toBe(409);
    // Applied on TTE at twice the price: a new drawing of its own, named as it was, at 300.
    const id = (await sets())[0]!.id;
    const applied = await app.inject({ method: 'POST', url: `${API.drawingSets}/${id}/apply`, payload: { symbol: 'TTE', scale: 2 } });
    expect(applied.statusCode, applied.body).toBe(200);
    const onTte = (await app.inject(`${API.drawings}?symbol=TTE`)).json<Drawing[]>();
    expect(onTte).toMatchObject([{ symbol: 'TTE', tool: 'horizontalStraightLine', points: [{ timestamp: SIMULATED_NOW, value: 300 }], name: 'Support' }]);
    expect(onTte[0]!.id).not.toBe(level.id);
    // Applied again on the same stock: nothing new, no drawing stacked on the one already there.
    const again = await app.inject({ method: 'POST', url: `${API.drawingSets}/${id}/apply`, payload: { symbol: 'TTE', scale: 2 } });
    // Applied again: the one it left is taken away and put back, no stacking.
    expect(again.json()).toEqual({ count: 1, skipped: 0, removed: [onTte[0]!.id] });
    expect((await app.inject(`${API.drawings}?symbol=TTE`)).json<Drawing[]>()).toHaveLength(1);
    // Another set applied on the stock replaces the first one's drawings; the trader's own drawing stays.
    const own = { ...level, id: 'a0a0a0a0-0000-4000-8000-00000000aa01', symbol: 'TTE', points: [{ timestamp: SIMULATED_NOW, value: 10 }], name: 'Mine' };
    await app.inject({ method: 'PUT', url: `${API.drawings}/${own.id}`, payload: own });
    await app.inject({ method: 'PUT', url: `${API.drawings}/${level.id}`, payload: { ...level, points: [{ timestamp: SIMULATED_NOW, value: 160 }] } });
    await app.inject({ method: 'POST', url: API.drawingSets, payload: { name: 'Other', symbol: 'AIR', lastPrice: 150 } });
    const other = (await sets()).find((s) => s.name === 'Other')!;
    const replaced = await app.inject({ method: 'POST', url: `${API.drawingSets}/${other.id}/apply`, payload: { symbol: 'TTE', scale: 1 } });
    expect(replaced.json()).toMatchObject({ count: 1, removed: [expect.any(String)] });
    const afterwards = (await app.inject(`${API.drawings}?symbol=TTE`)).json<Drawing[]>();
    expect(afterwards.map((d) => [d.name, d.points[0]!.value, d.set ?? null])).toEqual([['Mine', 10, null], ['Support', 160, other.id]]);
    // A copy a set of the stock left before the sets were marked (no set on it) goes too, known by its place.
    await app.inject({ method: 'POST', url: API.drawingSets, payload: { name: 'On TTE', symbol: 'TTE', lastPrice: 100 } });
    const onTteSet = (await sets()).find((s) => s.name === 'On TTE')!;
    const legacy = { ...level, id: 'a0a0a0a0-0000-4000-8000-00000000aa02', symbol: 'TTE', points: [{ timestamp: SIMULATED_NOW, value: 160 }], name: 'Support' };
    await app.inject({ method: 'PUT', url: `${API.drawings}/${legacy.id}`, payload: legacy });
    const once = await app.inject({ method: 'POST', url: `${API.drawingSets}/${onTteSet.id}/apply`, payload: { symbol: 'TTE', scale: 1 } });
    expect(once.json()).toMatchObject({ count: 2, removed: expect.arrayContaining([legacy.id]) });
    expect((await app.inject(`${API.drawings}?symbol=TTE`)).json<Drawing[]>().map((d) => [d.name, d.points[0]!.value])).toEqual([['Mine', 10], ['Support', 160]]);
    await app.inject({ method: 'DELETE', url: `${API.drawingSets}/${onTteSet.id}` });
    await app.inject({ method: 'DELETE', url: `${API.drawingSets}/${other.id}` });
    await app.inject({ method: 'DELETE', url: `${API.drawingSets}/${id}` });
    expect(await sets()).toEqual([]);
    expect((await app.inject({ method: 'POST', url: `${API.drawingSets}/${id}/apply`, payload: { symbol: 'TTE', scale: 1 } })).statusCode).toBe(404);
    await app.inject({ method: 'DELETE', url: `${API.drawings}?symbol=AIR` });
    await app.inject({ method: 'DELETE', url: `${API.drawings}?symbol=TTE` });
  });
});

describe('/api/drawings', () => {
  const line = {
    id: '3f0c9a52-6f43-4bd4-9a3e-2d6f1c8b7e10',
    symbol: 'AIR',
    tool: 'horizontalStraightLine',
    points: [{ timestamp: SIMULATED_NOW, value: 152.4 }],
    text: null,
  } as const;
  const put = (drawing: object, id: string = line.id) => app.inject({ method: 'PUT', url: `${API.drawings}/${id}`, payload: drawing });
  const list = async (symbol: string) => (await app.inject(`${API.drawings}?symbol=${symbol}`)).json<unknown[]>();

  it('keeps each drawing with its stock, and saves it again when it moves', async () => {
    expect((await put(line)).statusCode).toBe(204);
    expect((await put({ ...line, points: [{ timestamp: SIMULATED_NOW, value: 150 }] })).statusCode).toBe(204);

    expect(await list('AIR')).toEqual([{ ...line, points: [{ timestamp: SIMULATED_NOW, value: 150 }] }]);
    expect(await list('TTE')).toEqual([]);
  });

  it('removes one drawing, or every drawing of a stock', async () => {
    const second = { ...line, id: '9b1e2f30-7c4d-4e5f-8a6b-1c2d3e4f5a6b', tool: 'segment', points: [line.points[0], { timestamp: SIMULATED_NOW + 60_000, value: 155 }] };
    await put(line);
    await put(second, second.id);

    await app.inject({ method: 'DELETE', url: `${API.drawings}/${line.id}` });
    expect(await list('AIR')).toEqual([second]);
    await app.inject({ method: 'DELETE', url: `${API.drawings}?symbol=AIR` });
    expect(await list('AIR')).toEqual([]);
  });

  it('keeps a drawing’s line dashed or dotted, plain when not said, and refuses another style', async () => {
    await put({ ...line, dash: 'dotted' });
    expect(await list('AIR')).toEqual([{ ...line, dash: 'dotted' }]);
    await put(line);
    expect(await list('AIR')).toEqual([line]);
    expect((await put({ ...line, dash: 'wavy' })).statusCode).toBe(400);
  });

  it('keeps an Elliott wave with its own look', async () => {
    const wave = {
      ...line,
      tool: 'elliottCorrection',
      points: [line.points[0], { timestamp: SIMULATED_NOW + 60_000, value: 140 }],
      style: { degree: 'primary', color: '#2962ff', width: 2, line: false },
    };
    await put(wave);
    expect(await list('AIR')).toEqual([wave]);
    expect((await put({ ...wave, style: { ...wave.style, degree: 'tiny' } })).statusCode).toBe(400);
  });

  it('keeps a drawing on the pane it was drawn on', async () => {
    const level = { ...line, pane: 'pane_rsi', points: [{ timestamp: SIMULATED_NOW, value: 70 }] };
    await put(level);
    expect(await list('AIR')).toEqual([level]);
    expect((await put({ ...level, pane: 'Pane RSI' })).statusCode).toBe(400);
  });

  it('keeps a rectangle prolonged to the right', async () => {
    const zone = { ...line, tool: 'rect', points: [line.points[0], { timestamp: SIMULATED_NOW + 60_000, value: 140 }], style: { extend: 'right' } };
    await put(zone);
    // A rectangle from before its text had any: no text, centred.
    expect(await list('AIR')).toEqual([{ ...zone, style: { extend: 'right', text: '', textAlign: 'center', textBaseline: 'middle' } }]);
    expect((await put({ ...zone, style: { extend: 'up' } })).statusCode).toBe(400);
    const labelled = { ...line, id: '9b1e2f30-7c4d-4e5f-8a6b-1c2d3e4f5a6b', style: { text: 'Support', textAlign: 'right', textPosition: 'below' } };
    await put(labelled, labelled.id);
    expect((await list('AIR')).find((d) => (d as { id: string }).id === labelled.id)).toEqual(labelled);
  });

  it('refuses a drawing it could not draw back', async () => {
    expect((await put({ ...line, tool: 'freehand' })).statusCode).toBe(400);
    expect((await put({ ...line, points: [] })).statusCode).toBe(400);
    expect((await put(line, '9b1e2f30-7c4d-4e5f-8a6b-1c2d3e4f5a6b')).statusCode).toBe(400);
  });
});

describe('trades placed without a decision', () => {
  const outsideTrade = () =>
    createExecutionStore(db).record([
      { execId: 'tws-1', permId: 7, orderRef: null, symbol: 'TTE', currency: 'EUR', side: 'BUY', qty: 10, price: 58, executedAt: SIMULATED_NOW, fxToBase: 1, commission: 3 },
      { execId: 'tws-2', permId: 8, orderRef: null, symbol: 'TTE', currency: 'EUR', side: 'SELL', qty: 10, price: 61, executedAt: SIMULATED_NOW + 60_000, fxToBase: 1, commission: 3 },
    ]);

  it('lets new orders go while a trade placed outside the desk has no thesis', async () => {
    outsideTrade();
    expect((await post(airbusOrder())).statusCode).toBe(200);
  });

  it('takes a setup set afterwards on a trade placed elsewhere, changed or taken back, the mistakes kept', async () => {
    outsideTrade();
    const tag = (payload: object) => app.inject({ method: 'PATCH', url: `${API.trades}/tws-1`, payload }).then((r) => r.json<TradeSummary>());
    expect((await app.inject(API.trades)).json<TradeSummary[]>()[0]).toMatchObject({ id: 'tws-1', decision: null, setup: null, mistakes: [] });
    expect(await tag({ setup: 'pullback' })).toMatchObject({ setup: 'pullback', mistakes: [] });
    expect(await tag({ mistakes: ['fomo'] })).toMatchObject({ setup: 'pullback', mistakes: ['fomo'] });
    expect(await tag({ setup: null })).toMatchObject({ setup: null, mistakes: ['fomo'] });
    // Airbus, still held: no mistake on a trade before its close.
    createExecutionStore(db).record([{ execId: 'tws-air', permId: 9, orderRef: null, symbol: 'AIR', currency: 'EUR', side: 'BUY', qty: 30, price: 150, executedAt: SIMULATED_NOW, fxToBase: 1, commission: 3 }]);
    const held = await app.inject({ method: 'PATCH', url: `${API.trades}/tws-air`, payload: { mistakes: ['fomo'] } });
    expect(held.json()).toEqual({ error: 'Mistakes are tagged on a closed trade.' });
  });

  it('keeps the trader\'s own rules adopted, and lets a proposal be adopted or rejected once', async () => {
    const added = await app.inject({ method: 'POST', url: API.rules, payload: { text: 'No more than 3 trades a day' } });
    expect(added.statusCode).toBe(201);
    expect(added.json<TradingRule[]>()).toMatchObject([{ status: 'adopted', author: 'trader' }]);
    expect((await app.inject({ method: 'POST', url: API.rules, payload: { text: '' } })).statusCode).toBe(400);
    const id = added.json<TradingRule[]>()[0]!.id;
    expect((await app.inject({ method: 'PATCH', url: `${API.rules}/${id}`, payload: { status: 'rejected' } })).statusCode).toBe(409);
    expect((await app.inject({ method: 'PATCH', url: `${API.rules}/${id}`, payload: { status: 'retired' } })).json<TradingRule[]>()[0]).toMatchObject({ status: 'retired' });
    expect((await app.inject({ method: 'PATCH', url: `${API.rules}/nothing`, payload: { status: 'adopted' } })).statusCode).toBe(404);
  });
});

describe('IB Gateway window', () => {
  it('opens only on a desk with a password, and then only to a session, until it is closed', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'desk-screen-'));
    const passwordFile = join(dir, 'vnc');
    writeFileSync(passwordFile, 'vnc-secret');
    const authPath = join(dir, 'desk-auth.json');
    const screenOf = (auth: ReturnType<typeof createDeskAuth>) =>
      buildServer({
        ...createDesk(db, gateway, () => SIMULATED_NOW),
        auth,
        gatewayScreen: { host: '127.0.0.1', port: 5900, passwordFile },
        allowedHosts: new Set(['localhost']),
        logger: false,
      });
    const open = screenOf(createDeskAuth(authPath, Date.now));
    // Without its account the whole desk is shut.
    const refused = await open.inject({ url: API.gatewayScreenPassword });
    expect(refused.statusCode).toBe(401);
    expect(refused.body).not.toContain('vnc-secret');
    await open.close();

    setDeskPassword(authPath, 'the desk’s password');
    const guarded = screenOf(createDeskAuth(authPath, Date.now));
    expect((await guarded.inject({ url: API.gatewayScreenPassword })).statusCode).toBe(401);
    const login = await guarded.inject({ method: 'POST', url: API.session, payload: { password: 'the desk’s password' } });
    const cookie = String(login.headers['set-cookie']).split(';')[0]!;
    const served = await guarded.inject({ url: API.gatewayScreenPassword, headers: { cookie } });
    expect(served.json()).toEqual({ password: 'vnc-secret' });
    // Over plain http on the machine the cookie cannot be Secure; through an HTTPS tunnel or proxy it is.
    expect(String(login.headers['set-cookie'])).not.toContain('Secure');
    const viaTunnel = await guarded.inject({ method: 'POST', url: API.session, payload: { password: 'the desk’s password' }, headers: { 'x-forwarded-proto': 'https' } });
    expect(String(viaTunnel.headers['set-cookie'])).toMatch(/; HttpOnly; SameSite=Strict; .*; Secure$/);
    const closed = await guarded.inject({ method: 'DELETE', url: API.session, headers: { cookie } });
    expect(String(closed.headers['set-cookie'])).toContain('Max-Age=0');
    expect((await guarded.inject({ url: API.gatewayScreenPassword, headers: { cookie } })).statusCode).toBe(401);
    await guarded.close();
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('request origin', () => {
  it('rejects a request whose host or origin is not this machine, however the path is spelled', async () => {
    const foreign = { host: 'evil.example:8650', origin: 'http://evil.example' };
    expect((await app.inject({ url: API.limits, headers: { host: foreign.host } })).statusCode).toBe(403);
    for (const url of [API.orders, '/%61pi/orders', '/API/orders']) {
      const response = await app.inject({ method: 'POST', url, payload: airbusOrder(), headers: foreign });
      expect(response.statusCode).toBe(403);
    }
    expect(count('trade_decision')).toBe(0);
  });

  it('accepts a request from this machine', async () => {
    const local = await app.inject({ url: API.limits, headers: { origin: 'http://localhost:5180' } });
    expect(local.statusCode).toBe(200);
  });
});

describe('trade_decision', () => {
  it('cannot be modified once written', async () => {
    await post(airbusOrder());
    expect(() => db.prepare("UPDATE trade_decision SET mode = 'live'").run()).toThrow('insert-only');
    expect(() => db.prepare('DELETE FROM trade_decision').run()).toThrow('insert-only');
  });
});

describe('Hermes settings', () => {
  const off = { enabled: false, url: null };
  const coach = { enabled: true, url: 'http://127.0.0.1:8644/webhooks/flight-desk-coach' };
  const settings = { mcpEnabled: true, mcpHost: '127.0.0.1', mcpPort: 20_000 + Math.floor(Math.random() * 20_000), reviews: off };

  it('shows a new MCP token once, keeps only whether secrets are set, and refuses an address open to every interface', async () => {
    const wide = await app.inject({ method: 'PUT', url: API.hermesSettings, payload: { ...settings, mcpHost: '0.0.0.0' } });
    expect(wide.statusCode).toBe(400);
    expect(wide.json<{ error: string }>().error).toContain('Pick a specific address: 0.0.0.0 would open the desk to the whole network.');

    const saved = await app.inject({ method: 'PUT', url: API.hermesSettings, payload: settings });
    expect(saved.json()).toMatchObject({ mcp: { enabled: true, tokenSet: false, status: { state: 'off' } } });

    const created = await app.inject({ method: 'POST', url: API.mcpToken });
    const { token, settings: after } = created.json<{ token: string; settings: { mcp: { tokenSet: boolean; status: { state: string } } } }>();
    expect(token.length).toBeGreaterThan(30);
    expect(after.mcp).toMatchObject({ tokenSet: true, status: { state: 'listening' } });
    expect((await app.inject({ url: API.hermesSettings })).body).not.toContain(token);

    const noSecret = await app.inject({ method: 'PUT', url: API.hermesSettings, payload: { ...settings, reviews: coach } });
    expect(noSecret.statusCode).toBe(400);
    const withSecret = await app.inject({
      method: 'PUT',
      url: API.hermesSettings,
      payload: { ...settings, reviews: { ...coach, secret: 'route-secret-of-sixteen' } },
    });
    expect(withSecret.json()).toMatchObject({ reviews: { enabled: true, secretSet: true } });
    expect(withSecret.body).not.toContain('route-secret-of-sixteen');

    expect((await app.inject({ method: 'DELETE', url: API.mcpToken })).json()).toMatchObject({ mcp: { tokenSet: false, status: { state: 'off' } } });
  });
});

describe('the month of observation', () => {
  it('starts on either account: the limits block nothing on the real one either', async () => {
    const live = new (class extends ScriptedBroker {
      override account() {
        return { ...super.account(), mode: 'live' as const };
      }
    })();
    const liveApp = serverOn(live, openDatabase(':memory:'));
    expect((await liveApp.inject({ method: 'POST', url: API.observation, payload: { days: 30 } })).statusCode).toBe(200);
    await liveApp.close();
    expect((await app.inject({ method: 'POST', url: API.observation, payload: { days: 30 } })).statusCode).toBe(200);
  });

  it('ends when the trader stops it, and refuses a length that is none', async () => {
    const running = async () => (await app.inject(API.observation)).json();
    expect((await app.inject({ method: 'POST', url: API.observation, payload: { days: 0 } })).statusCode).toBe(400);
    await app.inject({ method: 'POST', url: API.observation, payload: { days: 30 } });
    const started = await running();
    expect((await app.inject({ method: 'DELETE', url: API.observation })).statusCode).toBeLessThan(300);
    expect(await running()).not.toEqual(started);
  });
});

describe('two stops made one', () => {
  it('refuses a merge that names no order, or one that is gone', async () => {
    const merge = (id: string, payload: object) => app.inject({ method: 'POST', url: `${API.orders}/${id}/merge`, headers: shownOn('paper'), payload });
    expect((await merge('gone', {})).statusCode).toBe(400);
    const missing = await merge('gone', { into: 'gone-too' });
    expect([missing.statusCode, missing.json().error]).toEqual([404, 'Order not found: it may just have filled or been cancelled.']);
  });
});

// 2 Jan. 2027: the desk put on the live account from the phone, a click of the computer's page still on the demo one
// closed the live position.
describe('a gesture from a page that shows another account than the desk’s', () => {
  const NAMES: Record<AccountChoice, string> = { paper: 'the demo account', live: 'the live account', sim: 'the Simulation' };
  const brokerOn = (account: AccountChoice) => {
    const broker = account === 'sim' ? new SimulationDouble() : new ScriptedBroker();
    const told = broker.account.bind(broker);
    return Object.assign(broker, { account: () => ({ ...told(), mode: account === 'live' ? ('live' as const) : ('paper' as const) }) });
  };
  const STOP = `${API.orders}/SIM-1-AIR-stop`;
  const gestures = [
    ['moves', { method: 'PATCH', url: STOP, payload: { price: 146 } }],
    ['resizes', { method: 'PATCH', url: STOP, payload: { qty: 9 } }],
    ['merges', { method: 'POST', url: `${STOP}/merge`, payload: { into: 'SIM-1-AIR-target' } }],
    ['cancels', { method: 'DELETE', url: STOP }],
    ['closes', { method: 'POST', url: `${API.positions}/SAN/close`, payload: {} }],
  ] as const;
  const PAIRS = [['paper', 'live'], ['live', 'paper'], ['paper', 'sim'], ['sim', 'paper'], ['live', 'sim'], ['sim', 'live']] as const;

  it.each(PAIRS)('touches nothing from a page on %s once the desk is on %s, and says both', async (shown, now) => {
    const broker = brokerOn(now);
    const desk = serverOn(broker, openDatabase(':memory:'));
    expect(accountChoice(broker.account())).toBe(now);
    await desk.inject({ method: 'POST', url: API.orders, payload: airbusOrder({ mode: now }) });
    const held = () => JSON.stringify([broker.account().orders, broker.account().positions]);
    const before = held();
    for (const [does, request] of gestures) {
      const answer = await desk.inject({ ...request, headers: shownOn(shown) });
      expect([answer.statusCode, answer.json()], does).toEqual([409, { error: `Nothing was sent: this page was on ${NAMES[shown]}, the desk is now on ${NAMES[now]}.`, accountMoved: true }]);
      // A page opened before the desk's update says no account: it asks for the new page, the cancel included.
      for (const headers of [{}, { 'x-desk-account': 'demo' }]) {
        const old = await desk.inject({ ...request, headers });
        expect([old.statusCode, old.json()], does).toEqual([409, { error: 'Reload this page first.' }]);
      }
    }
    expect(held()).toBe(before);
    // The same gesture from a page on the desk's account goes through.
    expect((await desk.inject({ method: 'DELETE', url: STOP, headers: shownOn(now) })).statusCode).toBe(204);
    expect(held()).not.toBe(before);
    await desk.close();
  });
});
