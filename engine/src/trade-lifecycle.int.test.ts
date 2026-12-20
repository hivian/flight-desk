import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { API, MCP_PATH } from '../../shared/api.ts';
import { quantityFor, sizingFor, type Plan } from '../../shared/risk.ts';
import { OrderRequest, type OrderPlaced, type TradeSummary } from '../../shared/schemas.ts';
import type { BrokerExecution } from './broker/gateway.ts';
import { openDatabase, type Db } from './db/database.ts';
import { createDesk } from './desk.ts';
import { buildServer } from './server.ts';
import { airbusOrder, ScriptedBroker, SIMULATED_NOW } from './test-fixtures.ts';
import { markTestTrades } from './trades/current-trades.ts';
import { createExecutionStore } from './trades/execution-store.ts';
import { createCoachingStore } from './coaching/coaching-store.ts';

// A trade from its plan to its close, through the engine's API, on a simulated broker that fills as the price moves:
// what leaves for the broker, what the account then holds and risks, and what the closed trade reads.
// The broker's account: 48 250 € of capital, 1 USD = 0,92 €, 2 € of commission per fill.
const NAV = 48_250;
const USD = 0.92;
const COMMISSION = 2;
const RISK_PCT = 0.5;

let db: Db;
let broker: ScriptedBroker;
let app: ReturnType<typeof buildServer>;

beforeEach(() => {
  db = openDatabase(':memory:');
  broker = new ScriptedBroker({ fills: true });
  app = buildServer({ ...createDesk(db, broker, () => SIMULATED_NOW + 60_000), allowedHosts: new Set(['localhost']), logger: false });
  return () => app.close();
});

// The quantity the ticket would ask for: the risk chosen over the risk per share, in the base currency.
const sized = (plan: Plan, currency: 'EUR' | 'USD') => quantityFor(plan, sizingFor(broker.account(), { currency }, RISK_PCT));

const send = (plan: Plan & { symbol: string; orderType?: 'LMT' | 'STP' | 'MKT' }, qty: number, extra = {}) =>
  app.inject({ method: 'POST', url: API.orders, payload: OrderRequest.parse(airbusOrder({ orderType: 'LMT', ...plan, qty, ...extra })) });

const legs = (symbol: string) => broker.account().orders.filter((o) => o.symbol === symbol && o.ownedByDesk);
const position = (symbol: string) => broker.account().positions.find((p) => p.symbol === symbol);
// The engine reads the day's fills from the broker every minute: read here at once.
const trades = async () => {
  createExecutionStore(db).record(await broker.executions());
  return (await app.inject(API.trades)).json<TradeSummary[]>();
};
const cancel = (id: string) => app.inject({ method: 'DELETE', url: `${API.orders}/${id}` });
const reprice = (id: string, price: number) => app.inject({ method: 'PATCH', url: `${API.orders}/${id}`, payload: { price } });

const TTE: Plan & { symbol: string } = { symbol: 'TTE', side: 'LONG', entry: 58, stop: 56, target: 62 };

describe('a long trade from its plan to its target', () => {
  it('sends the bracket sized to the risk, opens at the entry, closes at the target, and reads its result in R', async () => {
    const baseline = broker.account().openRiskPct;
    const qty = sized(TTE, 'EUR');
    // 0,5 % of 48 250 € is 241,25 €; 2 € at risk per share: 120 shares.
    expect(qty).toBe(120);

    const sent = await send(TTE, qty);
    expect(sent.statusCode).toBe(200);
    const { brokerOrderId, checks } = sent.json<OrderPlaced>();
    expect(checks.find((c) => c.kind === 'TRADE_RISK_PCT')?.measured).toBeCloseTo((120 * 2 * 100) / NAV);
    expect(legs('TTE').map(({ role, action, price, qty: legQty }) => [role, action, price, legQty])).toEqual([
      ['entry', 'BUY', 58, 120],
      ['target', 'SELL', 62, 120],
      ['stop', 'SELL', 56, 120],
    ]);
    // A stop whose entry still waits guards nothing yet: the open risk stays as it was.
    expect(broker.account().openRiskPct).toBeCloseTo(baseline);

    broker.setPrice('TTE', 58.1);
    expect(position('TTE')).toBeUndefined();
    broker.setPrice('TTE', 58);
    expect(position('TTE')).toMatchObject({ qty: 120, avgCost: 58 });
    expect(legs('TTE').map((o) => o.role)).toEqual(['target', 'stop']);
    expect(broker.account().openRiskPct).toBeCloseTo(baseline + (120 * 2 * 100) / NAV);
    expect(await trades()).toEqual([
      expect.objectContaining({ symbol: 'TTE', side: 'LONG', qty: 120, entryPrice: 58, exitPrice: null, pnl: null, closedAt: null }),
    ]);

    broker.setPrice('TTE', 62);
    expect(position('TTE')).toBeUndefined();
    // The target filled, the stop went with it: nothing is left working.
    expect(legs('TTE')).toEqual([]);
    expect(broker.account().openRiskPct).toBeCloseTo(baseline);

    const [trade] = await trades();
    const pnl = 4 * 120 - 2 * COMMISSION;
    expect(trade).toMatchObject({ side: 'LONG', qty: 120, entryPrice: 58, exitPrice: 62, commissions: 2 * COMMISSION, pnl });
    expect(trade!.r).toBeCloseTo(pnl / (2 * 120));
    expect(trade!.decision).toMatchObject({ thesis: 'Cassure du range hebdo', stop: 56, target: 62 });
    expect(trade!.closedAt).not.toBeNull();
    expect(brokerOrderId).toBe('SIM-1-TTE');
  });
});

describe('a long trade stopped out', () => {
  it('fills the stop at the market through a gap, and counts the loss past one R as it fell', async () => {
    await send(TTE, 120);
    broker.setPrice('TTE', 58);
    // The price opens under the stop: the stop fills at the market, 0,50 lower.
    broker.setPrice('TTE', 55.5);
    expect(position('TTE')).toBeUndefined();
    expect(legs('TTE')).toEqual([]);

    const [trade] = await trades();
    const pnl = -2.5 * 120 - 2 * COMMISSION;
    expect(trade).toMatchObject({ entryPrice: 58, exitPrice: 55.5, pnl });
    expect(trade!.r).toBeCloseTo(pnl / 240);
    expect(trade!.r!).toBeLessThan(-1);
  });
});

describe('a short stop entry in dollars', () => {
  const AMZN: Plan & { symbol: string; orderType: 'STP' } = { symbol: 'AMZN', side: 'SHORT', orderType: 'STP', entry: 180, stop: 186, target: 168 };

  beforeEach(() => broker.follow({ symbol: 'AMZN', currency: 'USD', primaryExchange: 'NASDAQ' }));

  it('sizes in euros, sells once the price falls through the entry, and reads the stop-out in euros', async () => {
    const qty = sized(AMZN, 'USD');
    // 241,25 € over 6 $ × 0,92 per share: 43 shares.
    expect(qty).toBe(43);
    // A stop entry is measured against the market's price now: none known yet, it would not go.
    expect((await send(AMZN, qty)).statusCode).toBe(409);
    broker.setPrice('AMZN', 182);
    expect((await send(AMZN, qty)).statusCode).toBe(200);
    expect(legs('AMZN').map(({ role, action }) => [role, action])).toEqual([
      ['entry', 'SELL'],
      ['target', 'BUY'],
      ['stop', 'BUY'],
    ]);

    broker.setPrice('AMZN', 181);
    expect(position('AMZN')).toBeUndefined();
    // Through the entry: a stop entry sells at the market, 0,20 under it.
    broker.setPrice('AMZN', 179.8);
    expect(position('AMZN')).toMatchObject({ qty: -43, avgCost: 179.8 });
    expect(broker.account().openRiskPct).toBeGreaterThan(0);

    broker.setPrice('AMZN', 186.2);
    expect(position('AMZN')).toBeUndefined();

    const [trade] = await trades();
    const pnl = (179.8 - 186.2) * 43 * USD - 2 * COMMISSION;
    expect(trade).toMatchObject({ symbol: 'AMZN', currency: 'USD', side: 'SHORT', qty: 43, entryPrice: 179.8, exitPrice: 186.2 });
    expect(trade!.pnl).toBeCloseTo(pnl);
    expect(trade!.r).toBeCloseTo(pnl / ((186 - 179.8) * 43 * USD));
  });

  it('refuses a stop entry the price has already passed: it would sell at once, below the plan', async () => {
    broker.setPrice('AMZN', 179);
    const refused = await send(AMZN, 43);
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toMatch(/partirait tout de suite au marché/);
    expect(legs('AMZN')).toEqual([]);
  });
});

describe('a market order', () => {
  it('measures its risk from the last price, fills there at once and leaves its stop and target working', async () => {
    broker.setPrice('TTE', 58.4);
    const sent = await send({ ...TTE, orderType: 'MKT' }, 120);
    expect(sent.statusCode).toBe(200);
    expect(sent.json<OrderPlaced>().checks.find((c) => c.kind === 'TRADE_RISK_PCT')?.measured).toBeCloseTo((120 * 2.4 * 100) / NAV);
    expect(position('TTE')).toMatchObject({ qty: 120, avgCost: 58.4 });
    expect(legs('TTE').map((o) => o.role)).toEqual(['target', 'stop']);
  });
});

describe('an open position', () => {
  const opened = async () => {
    await send(TTE, 120);
    broker.setPrice('TTE', 58);
    return legs('TTE').find((o) => o.role === 'stop')!;
  };

  it('closes at the market from the chart, its stop and target cancelled after it, and refuses what it could not undo', async () => {
    await opened();
    const close = (symbol: string) => app.inject({ method: 'POST', url: `${API.positions}/${symbol}/close`, payload: {} });
    // AAPL is held with orders placed outside the desk: they would outlive the position.
    expect((await close('AAPL')).json().error).toMatch(/hors du poste/);
    // An entry still waiting on TTE would fill after the close.
    await send({ ...TTE, entry: 50, stop: 48, target: 55 }, 10, { acknowledgedBreaches: ['POSITION_PCT'] });
    expect((await close('TTE')).json().error).toMatch(/entrée de TTE attend encore/);
    await cancel(legs('TTE').find((o) => o.role === 'entry')!.id);

    const closed = await close('TTE');
    expect(closed.statusCode, closed.body).toBe(204);
    expect(position('TTE')).toBeUndefined();
    expect(legs('TTE')).toEqual([]);
    expect((await close('TTE')).json().error).toMatch(/Aucune position TTE/);
  });

  it('cancels its stop as the trader asks: the position is left without one, its open risk unknown', async () => {
    const stop = await opened();
    expect((await cancel(stop.id)).statusCode).toBe(204);
    expect(legs('TTE').some((o) => o.id === stop.id)).toBe(false);
    expect(broker.account().openRiskPct).toBeNaN();
  });

  it('moves a stop away past the trade limit, as the limits only warn, then tightens it past the entry once the price has run', async () => {
    const baseline = broker.account().openRiskPct;
    const stop = await opened();
    // 8 € a share on 120 shares: 2 % of the capital, over the 1 % a trade may risk.
    expect((await reprice(stop.id, 50)).statusCode).toBe(204);
    expect(legs('TTE').find((o) => o.role === 'stop')!.price).toBe(50);

    expect((await reprice(stop.id, 57)).statusCode).toBe(204);
    // One euro a share left at risk.
    expect(broker.account().openRiskPct).toBeCloseTo(baseline + (1 * 120 * 100) / NAV);

    broker.setPrice('TTE', 61);
    expect((await reprice(stop.id, 58.5)).statusCode).toBe(204);
    // Above the entry the stop locks a gain: this trade risks nothing more.
    broker.setPrice('TTE', 58.4);
    const [trade] = await trades();
    expect(trade!.pnl).toBeCloseTo(0.4 * 120 - 2 * COMMISSION);
  });

  it('refuses a target the market would fill at once', async () => {
    await opened();
    broker.setPrice('TTE', 61);
    const target = legs('TTE').find((o) => o.role === 'target')!;
    expect((await reprice(target.id, 60.5)).statusCode).toBe(409);
    expect(legs('TTE').find((o) => o.role === 'target')!.price).toBe(62);
  });

});

describe('a position built from two brackets', () => {
  it("reads each bracket as its own trade with its own decision, and counts the position's risk to its farthest stop", async () => {
    const baseline = broker.account().openRiskPct;
    await send(TTE, 120);
    // Added to the 120 the first bracket buys, the stock passes 20 % of the capital: the breach is accepted.
    await send({ symbol: 'TTE', side: 'LONG', entry: 57, stop: 55, target: 61 }, 60, {
      decision: { thesis: 'Renfort sur le support', invalidation: 'Clôture sous 55' },
      acknowledgedBreaches: ['POSITION_PCT'],
    });
    broker.setPrice('TTE', 57);
    expect(position('TTE')).toMatchObject({ qty: 180, avgCost: 57 });
    // Every share counted down to 55, the lower of the two stops: more than the 240 € the stops really risk, never less.
    expect(broker.account().openRiskPct).toBeCloseTo(baseline + (180 * 2 * 100) / NAV);

    broker.setPrice('TTE', 61);
    expect(position('TTE')).toMatchObject({ qty: 120 });
    expect(legs('TTE').map((o) => [o.role, o.price, o.qty])).toEqual([
      ['target', 62, 120],
      ['stop', 56, 120],
    ]);
    broker.setPrice('TTE', 62);

    const closed = await trades();
    expect(closed.map(({ qty, exitPrice, pnl, decision }) => [qty, exitPrice, pnl, decision?.thesis])).toEqual(
      expect.arrayContaining([
        [120, 62, 5 * 120 - 2 * COMMISSION, 'Cassure du range hebdo'],
        [60, 61, 4 * 60 - 2 * COMMISSION, 'Renfort sur le support'],
      ]),
    );
  });
});

describe('when things go wrong', () => {
  it('places a bracket once after a lost broker answer, and its trade carries the decision it was sent with', async () => {
    const failing = new ScriptedBroker({ failures: 1, fills: true });
    const server = buildServer({ ...createDesk(db, failing, () => SIMULATED_NOW + 60_000), allowedHosts: new Set(['localhost']), logger: false });
    const order = OrderRequest.parse(airbusOrder({ ...TTE, qty: 120 }));
    const post = () => server.inject({ method: 'POST', url: API.orders, payload: order });

    expect((await post()).statusCode).toBe(502);
    expect(failing.account().orders.filter((o) => o.symbol === 'TTE')).toEqual([]);
    expect((await post()).statusCode).toBe(200);
    expect((await post()).json<OrderPlaced>().replayed).toBe(true);
    expect(failing.account().orders.filter((o) => o.role === 'entry' && o.symbol === 'TTE')).toHaveLength(1);

    failing.setPrice('TTE', 58);
    failing.setPrice('TTE', 62);
    createExecutionStore(db).record(await failing.executions());
    const closed = (await server.inject(API.trades)).json<TradeSummary[]>();
    expect(closed).toHaveLength(1);
    expect(closed[0]).toMatchObject({ qty: 120, pnl: 4 * 120 - 2 * COMMISSION, decision: { thesis: 'Cassure du range hebdo', stop: 56 } });
    await server.close();
  });

  it('refuses a new order while IBKR is away, and reads the fills made meanwhile once it is back', async () => {
    await send(TTE, 120);
    broker.setPrice('TTE', 58);
    broker.offline = true;
    const refused = await send({ symbol: 'TTE', side: 'LONG', entry: 57, stop: 55, target: 61 }, 60);
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toBe("IBKR est déconnecté : l'ordre n'est pas parti.");
    // At the broker the stop still works while the desk is cut off.
    broker.setPrice('TTE', 56);
    broker.offline = false;

    const [trade] = await trades();
    expect(trade).toMatchObject({ entryPrice: 58, exitPrice: 56, pnl: -2 * 120 - 2 * COMMISSION });
    expect(trade!.r).toBeCloseTo((-240 - 4) / 240);
  });

  it('sends an order over a limit, the breach kept with it: the limits only warn', async () => {
    // Two and a half times the size: over the 1 % at risk per trade.
    const sent = await send(TTE, 300);
    expect(sent.statusCode).toBe(200);
    expect(sent.json<OrderPlaced>().checks.find((c) => c.kind === 'TRADE_RISK_PCT')?.state).toBe('breached');
  });
});

describe('a journal written by another process', () => {
  it('shows at once a verdict a script or a test suite wrote, though the engine itself wrote nothing since', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'desk-journal-'));
    const path = join(dir, 'desk.db');
    const journal = openDatabase(path);
    const server = buildServer({ ...createDesk(journal, broker, () => SIMULATED_NOW + 60_000), allowedHosts: new Set(['localhost']), logger: false });
    // A trade placed from TWS: its fills carry no order of the desk.
    const fill = (execId: string, side: BrokerExecution['side'], price: number): BrokerExecution => ({
      execId, permId: 1, orderRef: null, symbol: 'TTE', currency: 'EUR', side, qty: 10, price, executedAt: SIMULATED_NOW + execId.length, fxToBase: 1, commission: COMMISSION,
    });
    createExecutionStore(journal).record([fill('t1', 'BUY', 58), fill('t1-x', 'SELL', 59)]);
    const read = async () => (await server.inject(API.trades)).json<TradeSummary[]>()[0]!;
    expect((await read()).decision).toBeNull();

    const other = openDatabase(path);
    createCoachingStore(other).recordReview('t1', 'plan_followed', 'Essai automatique : pas un trade.', SIMULATED_NOW);
    other.close();
    expect((await read()).review).toMatchObject({ verdict: 'plan_followed' });
    await server.close();
    journal.close();
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('a trade judged by Hermes', () => {
  const MCP = { host: '127.0.0.1', port: 20_000 + Math.floor(Math.random() * 20_000), token: 'a-token-long-enough-for-the-test' };
  const route = { enabled: true, url: 'http://127.0.0.1:8644/webhooks/flight-desk-coach', secret: 'a-route-secret-16' };

  it('is read and judged through MCP once closed, then carries its verdict', async () => {
    // The coaching route turned on a minute before the trade.
    const desk = createDesk(db, broker, () => SIMULATED_NOW - 60_000);
    desk.hermes.change({ mcpEnabled: true, mcpHost: MCP.host, mcpPort: MCP.port, alerts: { enabled: false, url: null }, reviews: route });
    desk.hermes.setToken(MCP.token);
    expect(await desk.mcp.apply({ enabled: true, host: MCP.host, port: MCP.port })).toMatchObject({ state: 'listening' });
    const server = buildServer({ ...desk, allowedHosts: new Set(['localhost']), logger: false });
    const client = new Client({ name: 'hermes-test', version: '1.0.0' });
    try {
      await server.inject({ method: 'POST', url: API.orders, payload: OrderRequest.parse(airbusOrder({ ...TTE, qty: 120 })) });
      broker.setPrice('TTE', 58);
      desk.executions.record(await broker.executions());
      broker.setPrice('TTE', 62);
      desk.executions.record(await broker.executions());
      const [closed] = desk.trades();

      // Hermes reads the trade, its decision and its price path, then records its verdict, once.
      await client.connect(new StreamableHTTPClientTransport(new URL(`http://${MCP.host}:${MCP.port}${MCP_PATH}`), { requestInit: { headers: { authorization: `Bearer ${MCP.token}` } } }));
      const text = (result: Awaited<ReturnType<Client['callTool']>>) => JSON.parse((result.content as { text: string }[])[0]!.text) as Record<string, unknown>;
      const read = text(await client.callTool({ name: 'get_trade', arguments: { trade_id: closed!.id } }));
      expect(read).toMatchObject({ id: closed!.id, entryPrice: 58, exitPrice: 62, decision: { thesis: 'Cassure du range hebdo', stop: 56, target: 62 } });
      expect((read.pricePath as { bars: unknown[] }).bars.length).toBeGreaterThan(0);
      const reasons = "Sortie à l'objectif prévu, sans toucher au stop : le plan est tenu.";
      // A mistake of the trader's list proposed with it, from the lists list_rules gives.
      expect(text(await client.callTool({ name: 'list_rules', arguments: {} }))).toMatchObject({ mistakes: expect.arrayContaining([expect.objectContaining({ id: 'early-exit' })]) });
      expect(text(await client.callTool({ name: 'record_review', arguments: { trade_id: closed!.id, verdict: 'plan_followed', reasons, mistakes: ['early-exit'] } }))).toMatchObject({ recorded: true });
      expect(await client.callTool({ name: 'record_review', arguments: { trade_id: closed!.id, verdict: 'lucky_win', reasons } })).toMatchObject({ isError: true });

      const [shown] = (await server.inject(API.trades)).json<TradeSummary[]>();
      expect(shown!.review).toMatchObject({ verdict: 'plan_followed', reasons, mistakes: ['early-exit'] });
      // Proposed only: the trade carries the trader's own tags, none yet.
      expect(shown!.mistakes).toEqual([]);
    } finally {
      await client.close();
      await desk.mcp.close();
      await server.close();
    }
  });
});

describe('a trade of the test suites', () => {
  it('is judged and counted as any other, and shown as a test', async () => {
    const desk = createDesk(db, broker, () => SIMULATED_NOW - 60_000);
    desk.hermes.change({
      mcpEnabled: false,
      mcpHost: '127.0.0.1',
      mcpPort: 8652,
      alerts: { enabled: false, url: null },
      reviews: { enabled: true, url: 'http://127.0.0.1:8644/webhooks/flight-desk-coach', secret: 'a-route-secret-16' },
    });
    const server = buildServer({ ...desk, allowedHosts: new Set(['localhost']), logger: false });
    await server.inject({ method: 'POST', url: API.orders, payload: OrderRequest.parse(airbusOrder({ ...TTE, qty: 120 })) });
    broker.setPrice('TTE', 58);
    broker.setPrice('TTE', 62);
    desk.executions.record(await broker.executions());
    const [trade] = desk.trades();
    expect(trade!.test).toBeUndefined();

    markTestTrades(db, [trade!.id]);
    const [shown] = (await server.inject(API.trades)).json<TradeSummary[]>();
    expect(shown).toMatchObject({ test: true, pnl: 4 * 120 - 2 * COMMISSION, decision: { stop: 56 } });
    await server.close();
  });
});
