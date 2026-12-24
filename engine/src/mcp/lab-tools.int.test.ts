import { createServer, type AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MCP_PATH } from '../../../shared/api.ts';
import { DEFAULT_LIMIT_CONFIG } from '../../../shared/risk.ts';
import type { Bar } from '../../../shared/schemas.ts';
import { DAY_MS, deskTime } from '../../../shared/time.ts';
import { IbkrDouble } from '../testing/ibkr-double.ts';
import { openDatabase, type Db } from '../db/database.ts';
import { createDesk, type Desk } from '../desk.ts';
import { SIMULATED_NOW } from '../test-fixtures.ts';
import { weeklyBars } from './lab-tools.ts';

const HOST = '127.0.0.1';
const TOKEN = 'a-token-long-enough-for-the-test';
// Thursday 2 Jan 2020, then a Friday, then the next week.
const DAY0 = deskTime('2020-01-02');
const day = (n: number) => DAY0 + n * DAY_MS;
const AAPL: Bar[] = [
  { time: day(0), open: 100, high: 101, low: 99, close: 100, volume: 1_000_000 },
  { time: day(1), open: 101, high: 103, low: 99.5, close: 102, volume: 1_000_000 },
  { time: day(4), open: 102, high: 111, low: 101, close: 109, volume: 1_000_000 },
  { time: day(5), open: 109, high: 110, low: 108, close: 108, volume: 1_000_000 },
  { time: day(6), open: 108, high: 109, low: 107, close: 107, volume: 1_000_000 },
];

// A free port from the system: a random one could fall in the range it hands out to outgoing connections.
const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const probe = createServer().once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });
let PORT = 0;
let desk: Desk;
let labDb: Db;
let client: Client;
const notify = vi.fn(async () => undefined);

const json = (result: Awaited<ReturnType<Client['callTool']>>) => {
  const text = (result.content as { text: string }[])[0]!.text;
  if (!/^[[{]/.test(text)) throw new Error(text);
  return JSON.parse(text) as Record<string, unknown>;
};
const call = async (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });
const settle = () => new Promise((resolve) => setImmediate(resolve));

beforeEach(async () => {
  PORT = await freePort();
  labDb = openDatabase(':memory:');
  desk = createDesk(openDatabase(':memory:'), new IbkrDouble({ now: () => SIMULATED_NOW, tickMs: 0 }), () => SIMULATED_NOW, { lab: labDb, labOn: true });
  // The trader route stands in: the turn's message is kept, nothing is posted.
  desk.hermes.change({ mcpEnabled: true, mcpHost: HOST, mcpPort: PORT, alerts: { enabled: false, url: null }, reviews: { enabled: false, url: null }, trader: { enabled: true, url: 'http://127.0.0.1:1/webhooks/x', secret: 'a-secret-long-enough-for-it' } });
  desk.lab.store.symbols.upsert({ symbol: 'AAPL', name: 'Apple', currency: 'USD', exchange: 'NASDAQ', minTick: 0.01 });
  desk.lab.store.bars.insert('AAPL', AAPL);
  desk.hermes.setToken(TOKEN);
  await desk.mcp.apply({ enabled: true, host: HOST, port: PORT });
  client = new Client({ name: 'hermes-test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://${HOST}:${PORT}${MCP_PATH}`), { requestInit: { headers: { authorization: `Bearer ${TOKEN}` } } }));
});
afterEach(async () => {
  await client.close();
  await desk.mcp.close();
  desk.lab.player.close();
  labDb.close();
  notify.mockClear();
});

describe('the lab tools', () => {
  it('serve a run to Hermes: bars never past the clock, an order guarded, filled on the next turn, the trades and stats after', async () => {
    const tools = (await client.listTools()).tools.map((t) => t.name);
    expect(tools).toEqual(expect.arrayContaining(['lab_get_run', 'lab_place_order', 'lab_end_turn', 'lab_write_strategy']));
    const run = desk.lab.player.createRun({ name: 'Trial', capital: 10_000, maxTurns: 300, startDay: '2020-01-02', baseCurrency: 'EUR' }, { EUR: 1, USD: 1, HKD: 0.11 });
    expect(json(await call('lab_list_runs', {}))).toMatchObject([{ id: run.id, status: 'ready' }]);
    expect((await call('lab_end_turn', { run_id: run.id, wake: { bars: 1 } })).isError).toBe(true);

    // The turn opens by the player (the route is unreachable here, so by hand); the clock stands on day 0.
    desk.lab.store.runs.update(run.id, { turnOpenedAt: SIMULATED_NOW, status: 'playing' });
    desk.lab.store.turns.open(run.id, { n: 1, clockStart: run.clock, openedAt: SIMULATED_NOW });
    const bars = json(await call('lab_get_bars', { run_id: run.id, symbol: 'AAPL', count: 10 })) as { bars: Bar[]; clock: string };
    expect(bars.bars).toHaveLength(1);
    expect(bars.clock).toBe('2020-01-02 00:00');
    expect(json(await call('lab_list_symbols', { run_id: run.id }))).toMatchObject({ symbols: [{ symbol: 'AAPL', close: 100, bars: 5 }] });
    expect((await call('lab_get_bars', { run_id: run.id, symbol: 'MC' })).isError).toBe(true);
    const indicators = json(await call('lab_get_indicators', { run_id: run.id, symbol: 'AAPL', indicators: [{ name: 'MA', params: [1] }], count: 5 })) as { times: string[] };
    expect(indicators.times).toEqual(['2020-01-02']);

    expect(json(await call('lab_write_strategy', { run_id: run.id, body: '# V1\nPullback to the 20-day average.', reason: 'First version.' }))).toEqual({ written: true, version: 1 });
    expect(json(await call('lab_get_strategy', { run_id: run.id }))).toMatchObject({ version: 1, strategies: [{ version: 1, body: '# V1\nPullback to the 20-day average.' }] });

    // Too much risk: refused, the limit named; sized by the risk: placed.
    const tooBig = await call('lab_place_order', { run_id: run.id, symbol: 'AAPL', side: 'LONG', order_type: 'LMT', entry: 100, stop: 95, target: 110, qty: 100, thesis: 'Pullback to support', invalidation: 'Close below 95', setup: 'pullback' });
    expect(tooBig.isError).toBe(true);
    expect((tooBig.content as { text: string }[])[0]!.text).toContain('Limit breached:');
    const placed = json(await call('lab_place_order', { run_id: run.id, symbol: 'AAPL', side: 'LONG', order_type: 'LMT', entry: 100, stop: 95, target: 110, risk_pct: 1, thesis: 'Pullback to support', invalidation: 'Close below 95', setup: 'pullback' })) as { placed: boolean; bracket: string; qty: number };
    expect(placed).toMatchObject({ placed: true, qty: 20 });
    expect(json(await call('lab_draw', { run_id: run.id, symbol: 'AAPL', drawings: [{ tool: 'horizontalRayLine', points: [{ time: '2020-01-02', price: 95 }] }] }))).toMatchObject({ drawn: [expect.any(String)], removed: [] });
    expect(json(await call('lab_get_drawings', { run_id: run.id, symbol: 'AAPL' }))).toMatchObject([{ tool: 'horizontalRayLine', points: [{ time: '2020-01-02', price: 95 }] }]);
    expect(json(await call('lab_write_note', { run_id: run.id, kind: 'turn', body: 'Buy AAPL on a pullback, stop 95.' }))).toMatchObject({ recorded: true });

    // The stop moved to the wrong side is refused; cut to half, accepted.
    expect((await call('lab_change_order', { run_id: run.id, order_id: `${placed.bracket}-stop`, price: 101 })).isError).toBe(true);
    expect(json(await call('lab_change_order', { run_id: run.id, order_id: `${placed.bracket}-stop`, price: 96 }))).toMatchObject({ changed: true, order: { price: 96 } });

    const ended = json(await call('lab_end_turn', { run_id: run.id, wake: { on_fill: true }, summary: 'Buy AAPL' })) as { ended: boolean; status: string; events: { kind: string }[] };
    expect(ended).toMatchObject({ ended: true, status: 'playing', events: [{ kind: 'fill' }] });
    await settle();
    // The next turn could not be posted (no Hermes at that address): the run says so, and still answers.
    expect(json(await call('lab_get_run', { run_id: run.id }))).toMatchObject({ run: { status: 'stuck', clock: '2020-01-03 00:00', cash: 10_000 - 2000 - 1 }, positions: [{ symbol: 'AAPL', qty: 20, avgCost: 100 }], workingOrders: [{ role: 'stop', price: 96 }, { role: 'target' }], sinceLastTurn: [{ kind: 'fill' }], trades: { open: 1, closed: 0 } });

    // Another turn: the target fills on the Monday bar.
    desk.lab.store.runs.update(run.id, { turnOpenedAt: SIMULATED_NOW, status: 'playing' });
    desk.lab.store.turns.open(run.id, { n: 2, clockStart: day(1), openedAt: SIMULATED_NOW });
    expect(json(await call('lab_end_turn', { run_id: run.id, wake: { on_fill: true } }))).toMatchObject({ events: [{ kind: 'fill' }, { kind: 'cancelled' }] });
    const trades = json(await call('lab_list_trades', { run_id: run.id })) as { trades: { setup: string; strategyVersion: number; pnl: number; r: number; decision: { stop: number } }[] };
    // The decision keeps the stop placed (95), not the one moved since (96): the R is measured against what was risked.
    expect(trades.trades[0]).toMatchObject({ setup: 'pullback', strategyVersion: 1, decision: { stop: 95, target: 110 } });
    expect(trades.trades[0]!.pnl).toBeCloseTo(200 - 2);
    const stats = json(await call('lab_get_stats', { run_id: run.id })) as { closedTrades: number; all: { wins: number }; bySetup: Record<string, { trades: number }>; equity: { returnPct: number } };
    expect(stats).toMatchObject({ closedTrades: 1, all: { wins: 1, losses: 0 }, bySetup: { pullback: { trades: 1 } } });
    expect(stats.equity.returnPct).toBeCloseTo(1.98, 1);

    // The trade in full: its plan as placed, the stop's move kept with the session it was made at, the target's fill.
    const [full] = desk.lab.player.tradesInFull(run.id);
    expect(full!.plan).toMatchObject({ orderType: 'LMT', entry: 100, stop: 95, stopSource: 'placed', target: 110, targetSource: 'placed', riskAsked: 1, riskPct: 1, riskLimit: 1, nav: 10_000, thesis: 'Pullback to support' });
    expect(full!.steps.map((step) => step.kind === 'change' ? `${step.at === day(0) ? 'day0' : step.at} ${step.role} ${step.before}→${step.after}` : step.kind === 'fill' ? `fill ${step.role}` : step.kind)).toEqual(['placed', 'day0 stop 95→96', 'fill entry', 'fill target']);
    expect(full).toMatchObject({ exit: 'target', risk: 100, changesFrom: null, excursion: { bars: 2, adverse: 0.5, favourable: 11 } });
    expect(desk.lab.store.changes.of(run.id)).toEqual([{ orderId: `${placed.bracket}-stop`, at: day(0), change: 'price', before: 95, after: 96 }]);
  });

  it('closes a position at the market and cancels its exits, and refuses what is not working', async () => {
    const run = desk.lab.player.createRun({ name: 'Trial', capital: 10_000, maxTurns: 300, startDay: '2020-01-02', baseCurrency: 'EUR' }, { EUR: 1, USD: 1, HKD: 0.11 });
    desk.lab.store.runs.update(run.id, { turnOpenedAt: SIMULATED_NOW, status: 'playing' });
    desk.lab.store.turns.open(run.id, { n: 1, clockStart: run.clock, openedAt: SIMULATED_NOW });
    expect((await call('lab_close_position', { run_id: run.id, symbol: 'AAPL' })).isError).toBe(true);
    const placed = json(await call('lab_place_order', { run_id: run.id, symbol: 'AAPL', side: 'LONG', order_type: 'MKT', stop: 95, target: 120, risk_pct: 1, thesis: 'Breakout', invalidation: 'Back below 100', setup: 'breakout' })) as { bracket: string };
    await call('lab_end_turn', { run_id: run.id, wake: { on_fill: true } });
    await settle();
    desk.lab.store.runs.update(run.id, { turnOpenedAt: SIMULATED_NOW, status: 'playing' });
    desk.lab.store.turns.open(run.id, { n: 2, clockStart: day(1), openedAt: SIMULATED_NOW });
    const closing = json(await call('lab_close_position', { run_id: run.id, symbol: 'AAPL' })) as { closing: boolean; cancelled: string[] };
    expect(closing).toMatchObject({ closing: true, cancelled: [`${placed.bracket}-stop`, `${placed.bracket}-target`] });
    expect((await call('lab_cancel_order', { run_id: run.id, order_id: `${placed.bracket}-stop` })).isError).toBe(true);
    const ended = json(await call('lab_end_turn', { run_id: run.id, wake: { on_fill: true } })) as { events: { text: string }[] };
    expect(ended.events[0]!.text).toContain('101.99');
    expect(json(await call('lab_get_run', { run_id: run.id }))).toMatchObject({ positions: [], workingOrders: [] });

    // Closed by Hermes: the exits he cancelled kept with the session, the close read from what filled, his turn with it.
    expect(desk.lab.store.changes.of(run.id)).toEqual([`${placed.bracket}-stop`, `${placed.bracket}-target`].map((orderId) => ({ orderId, at: day(1), change: 'cancel', before: null, after: null })));
    const [full] = desk.lab.player.tradesInFull(run.id);
    expect(full!.steps.map((step) => step.kind === 'fill' ? `fill ${step.role}${step.close ? ' close' : ''}` : step.kind === 'change' ? `${step.change} ${step.role}` : step.kind)).toEqual(['placed', 'fill entry', 'close', 'cancel stop', 'cancel target', 'fill target close']);
    expect(full).toMatchObject({ exit: 'closed', closeTurn: { n: 2 } });
    expect(full!.steps[1]).toMatchObject({ orderType: 'MKT', slippage: 0.01 });
  });

  it('rebuilds the stop of an order placed before stops were kept from the risk measured, flagged, a move before the log undated', async () => {
    const run = desk.lab.player.createRun({ name: 'Former', capital: 10_000, maxTurns: 300, startDay: '2020-01-02', baseCurrency: 'EUR' }, { EUR: 1, USD: 1, HKD: 0.11 });
    desk.lab.store.runs.update(run.id, { turnOpenedAt: SIMULATED_NOW, status: 'playing' });
    desk.lab.store.turns.open(run.id, { n: 1, clockStart: run.clock, openedAt: SIMULATED_NOW });
    const placed = json(await call('lab_place_order', { run_id: run.id, symbol: 'AAPL', side: 'LONG', order_type: 'LMT', entry: 100, stop: 95, target: 110, risk_pct: 1, thesis: 'Pullback', invalidation: 'Below 95', setup: 'pullback' })) as { bracket: string };
    await call('lab_end_turn', { run_id: run.id, wake: { on_fill: true } });
    await settle();
    // As an order of before 12 Dec. 2026 was kept: no stop nor target in its decision, its stop since moved to 97 with
    // no trace, and the change log started after it.
    labDb.prepare(`UPDATE lab_order SET decision_json = json_remove(decision_json, '$.stop', '$.target') WHERE id = ?`).run(`${placed.bracket}-entry`);
    labDb.prepare('UPDATE lab_order SET price = 97 WHERE id = ?').run(`${placed.bracket}-stop`);
    for (const role of ['entry', 'stop', 'target']) desk.lab.store.changes.record(run.id, { orderId: `${placed.bracket}-${role}`, at: day(1), change: 'log_start', before: null, after: null });

    const [full] = desk.lab.player.tradesInFull(run.id);
    expect(full!.plan).toMatchObject({ stopSource: 'risk', target: 110, targetSource: 'order' });
    expect(full!.plan!.stop).toBeCloseTo(95, 9);
    expect(full!.steps.filter((step) => step.kind === 'change')).toEqual([{ kind: 'change', at: null, role: 'stop', change: 'price', before: full!.plan!.stop, after: 97, rebuilt: true }]);
    expect(full).toMatchObject({ exit: 'open', changesFrom: day(1) });
    // R stays measured against the stop rebuilt, never against the moved one.
    expect(full!.risk).toBeCloseTo(100, 6);
  });
});

describe('weeklyBars', () => {
  it('folds the daily bars by Paris week, the week stamped with its first bar', () => {
    const weeks = weeklyBars(AAPL);
    expect(weeks).toHaveLength(2);
    expect(weeks[0]).toEqual({ time: day(0), open: 100, high: 103, low: 99, close: 102, volume: 2_000_000 });
    expect(weeks[1]).toEqual({ time: day(4), open: 102, high: 111, low: 101, close: 107, volume: 3_000_000 });
  });
});

describe('the lab\'s own rules', () => {
  it('refuses an entry under the liquidity floor, the day before a report, or while a review is due; proposes only from a proved version', async () => {
    // A report in two days, harvested before the run is made: it plays the events.
    desk.lab.store.events.replace('AAPL', [{ kind: 'report', day: '2020-01-04', amount: null }], 0);
    const run = desk.lab.player.createRun({ name: 'Rules', capital: 10_000, maxTurns: 300, startDay: '2020-01-02', baseCurrency: 'EUR' }, { EUR: 1, USD: 1, HKD: 0.11 });
    desk.lab.store.runs.update(run.id, { turnOpenedAt: SIMULATED_NOW, status: 'playing' });
    desk.lab.store.turns.open(run.id, { n: 1, clockStart: run.clock, openedAt: SIMULATED_NOW });
    const order = { run_id: run.id, symbol: 'AAPL', side: 'LONG', order_type: 'LMT', entry: 100, stop: 95, target: 110, risk_pct: 1, thesis: 'Pullback to support', invalidation: 'Close below 95', setup: 'pullback' };
    const text = async (r: Awaited<ReturnType<Client['callTool']>>) => (r.content as { text: string }[])[0]!.text;
    expect(await text(await call('lab_place_order', order))).toContain('AAPL reports on 2020-01-04');
    const screen = json(await call('lab_list_symbols', { run_id: run.id })) as { symbols: { symbol: string; liquid: boolean; nextReport: string | null; dollarVolumeM: number }[] };
    expect(screen.symbols[0]).toMatchObject({ symbol: 'AAPL', liquid: true, nextReport: '2020-01-04' });
    desk.lab.store.events.replace('AAPL', [], 0);
    // Thin: the bars' volume cut down.
    desk.lab.store.bars.insert('AAPL', AAPL.map((bar) => ({ ...bar, volume: 10 })));
    expect(await text(await call('lab_place_order', order))).toContain('liquidity floor');
    desk.lab.store.bars.insert('AAPL', AAPL);
    // A review due: the NAV fell since the version (written before the clock, as a turn earlier would have).
    desk.lab.store.strategy.write(run.id, { version: 1, writtenAt: run.clock - 2, body: '# V1', reason: 'first' });
    desk.lab.store.runs.update(run.id, { strategyVersion: 1 });
    desk.lab.store.equity.record(run.id, { time: run.clock - 1, nav: 10_000, cash: 10_000 });
    desk.lab.store.equity.record(run.id, { time: run.clock, nav: 9_000, cash: 9_000 });
    expect(await text(await call('lab_place_order', order))).toContain('Review due');
    expect(json(await call('lab_get_run', { run_id: run.id }))).toMatchObject({ reviewDue: true, reviewReason: expect.stringContaining('fell') });
    await call('lab_write_note', { run_id: run.id, kind: 'review', body: 'Read: the fall comes from two tight stops.' });
    expect(json(await call('lab_place_order', order))).toMatchObject({ placed: true });
    // Proposals: never from the research period; from a holdout run, refused under sixty trades.
    expect(await text(await call('lab_propose_trade', { ...order, run_id: run.id }))).toContain('Only a holdout run');
    const holdout = desk.lab.player.createRun({ name: 'Validation', capital: 10_000, maxTurns: 300, startDay: '2023-01-02', baseCurrency: 'EUR', fromRun: { runId: run.id, version: 1 } }, { EUR: 1, USD: 1, HKD: 0.11 });
    expect(holdout).toMatchObject({ holdout: true, source: { runId: run.id, version: 1 }, strategyVersion: 1 });
    expect(await text(await call('lab_propose_trade', { ...order, run_id: holdout.id }))).toContain('it takes 60');
    expect(json(await call('lab_list_proposals', {}))).toEqual([]);
    // Frozen there: no new version, no backtest; and the version plays the holdout once, even through a copy.
    expect(await text(await call('lab_write_strategy', { run_id: holdout.id, body: '# V2', reason: 'test' }))).toContain('frozen');
    expect(await text(await call('lab_backtest', { run_id: holdout.id, name: 'x', hypothesis: 'A hypothesis written before.', entry: 'close > 1', stop: 'low' }))).toContain('Holdout run: no backtest, the strategy is frozen and the period must teach the research nothing.');
    const again = { name: 'Left', capital: 10_000, maxTurns: 300, startDay: '2023-01-02', baseCurrency: 'EUR' as const };
    expect(() => desk.lab.player.createRun({ ...again, fromRun: { runId: run.id, version: 1 } }, { EUR: 1, USD: 1, HKD: 0.11 })).toThrow(/This strategy version already played the holdout: once per version\./);
    expect(() => desk.lab.player.createRun({ ...again, fromRun: { runId: holdout.id, version: 1 } }, { EUR: 1, USD: 1, HKD: 0.11 })).toThrow(/This strategy version already played the holdout: once per version\./);
    expect(() => desk.lab.player.createRun(again, { EUR: 1, USD: 1, HKD: 0.11 })).toThrow(/The holdout \(from .*\) is played with a strategy written on the research period: take one over\./);
  });

  it('erases the drawings tied to a bracket when it closes', async () => {
    const run = desk.lab.player.createRun({ name: 'Drawings', capital: 10_000, maxTurns: 300, startDay: '2020-01-02', baseCurrency: 'EUR' }, { EUR: 1, USD: 1, HKD: 0.11 });
    desk.lab.store.runs.update(run.id, { turnOpenedAt: SIMULATED_NOW, status: 'playing' });
    desk.lab.store.turns.open(run.id, { n: 1, clockStart: run.clock, openedAt: SIMULATED_NOW });
    const placed = json(await call('lab_place_order', { run_id: run.id, symbol: 'AAPL', side: 'LONG', order_type: 'MKT', stop: 95, target: 102.5, risk_pct: 1, thesis: 'Breakout', invalidation: 'Back below 100', setup: 'breakout' })) as { bracket: string };
    await call('lab_draw', { run_id: run.id, symbol: 'AAPL', bracket: placed.bracket, drawings: [{ tool: 'horizontalRayLine', points: [{ time: '2020-01-02', price: 95 }] }] });
    await call('lab_draw', { run_id: run.id, symbol: 'AAPL', drawings: [{ tool: 'horizontalRayLine', points: [{ time: '2020-01-02', price: 90 }], text: 'support' }] });
    expect(json(await call('lab_get_drawings', { run_id: run.id, symbol: 'AAPL' }))).toHaveLength(2);
    // The market entry fills on day 1, the target on day 4 (high 111): the bracket closes, its ray goes, the support stays.
    await call('lab_end_turn', { run_id: run.id, wake: { bars: 3 } });
    expect(json(await call('lab_get_drawings', { run_id: run.id, symbol: 'AAPL' }))).toMatchObject([{ text: 'support' }]);
  });
});

describe('the lab tools, at their edges', () => {
  const text = (r: Awaited<ReturnType<Client['callTool']>>) => (r.content as { text: string }[])[0]!.text;
  const refused = async (name: string, args: Record<string, unknown>) => {
    const r = await call(name, args);
    expect(r.isError, `${name} should refuse`).toBe(true);
    return text(r);
  };
  const playing = (name = 'Edges') => {
    const run = desk.lab.player.createRun({ name, capital: 10_000, maxTurns: 300, startDay: '2020-01-02', baseCurrency: 'EUR' }, { EUR: 1, USD: 1, HKD: 0.11 });
    desk.lab.store.runs.update(run.id, { turnOpenedAt: SIMULATED_NOW, status: 'playing' });
    desk.lab.store.turns.open(run.id, { n: 1, clockStart: run.clock, openedAt: SIMULATED_NOW });
    return run;
  };
  const order = { symbol: 'AAPL', side: 'LONG', order_type: 'LMT', entry: 100, stop: 95, target: 110, risk_pct: 1, thesis: 'Pullback to support', invalidation: 'Close below 95', setup: 'pullback' };

  it('plays a run made before the companies’ events were harvested without them: no blackout, no dates, and says so', async () => {
    const run = playing('Before the events');
    desk.lab.store.events.replace('AAPL', [{ kind: 'report', day: '2020-01-04', amount: null }], 0);
    expect((json(await call('lab_get_run', { run_id: run.id })) as { run: Record<string, unknown> }).run).toMatchObject({ barSource: 'ibkr', companyEvents: false });
    const screen = json(await call('lab_list_symbols', { run_id: run.id })) as { symbols: Record<string, unknown>[] };
    expect(screen.symbols[0]).toMatchObject({ symbol: 'AAPL', nextReport: null });
    expect(json(await call('lab_place_order', { run_id: run.id, ...order }))).toMatchObject({ placed: true });
  });

  it('keeps a version\'s rules setup by setup, and refuses a field it does not know or one past its length', async () => {
    const run = playing();
    expect(json(await call('lab_write_strategy', { run_id: run.id, body: '# V1', reason: 'first' }))).toEqual({ written: true, version: 1 });
    const rules = [{ setup: 'pullback', timeframe: '1D', universe: 'SBF 120', entry: 'Limit on the return to the 20-day average', stop: 'Below the last low', exit: '2R target', size: '1% of the NAV', invalidation: 'Close below the 50-day average' }, { setup: 'breakout' }];
    expect(json(await call('lab_write_strategy', { run_id: run.id, body: '# V2', reason: 'rules', rules }))).toEqual({ written: true, version: 2 });
    expect(json(await call('lab_get_strategy', { run_id: run.id }))).toMatchObject({ version: 2, strategies: [{ version: 2, rules }, { version: 1 }] });
    expect(desk.lab.store.strategy.all(run.id).find((s) => s.version === 1)).not.toHaveProperty('rules');
    expect(await refused('lab_write_strategy', { run_id: run.id, body: '# V3', reason: 'x', rules: [{ setup: 'pullback', target: '2R' }] })).toMatch(/target|Unrecognized/i);
    expect(await refused('lab_write_strategy', { run_id: run.id, body: '# V3', reason: 'x', rules: [{ setup: 'x'.repeat(41) }] })).toMatch(/setup|40/);
    expect(await refused('lab_write_strategy', { run_id: run.id, body: '# V3', reason: 'x', rules: [] })).toMatch(/rules/);
    expect(desk.lab.store.strategy.latest(run.id)?.version).toBe(2);
  });

  it('refuses a run it does not know on every tool that takes one', async () => {
    const run_id = 'nope';
    for (const [name, args] of [
      ['lab_get_run', {}], ['lab_list_symbols', {}], ['lab_get_bars', { symbol: 'AAPL' }], ['lab_get_indicators', { symbol: 'AAPL', indicators: [{ name: 'MA' }] }], ['lab_get_swings', { symbol: 'AAPL' }],
      ['lab_list_trades', {}], ['lab_get_stats', {}], ['lab_get_strategy', {}], ['lab_get_drawings', { symbol: 'AAPL' }], ['lab_place_order', order], ['lab_change_order', { order_id: 'x', price: 1 }], ['lab_cancel_order', { order_id: 'x' }],
      ['lab_close_position', { symbol: 'AAPL' }], ['lab_write_strategy', { body: 'x', reason: 'y' }], ['lab_write_note', { kind: 'turn', body: 'x' }], ['lab_draw', { symbol: 'AAPL' }], ['lab_propose_trade', order], ['lab_end_turn', { wake: { bars: 1 } }],
    ] as const) {
      expect(await refused(name, { run_id, ...args })).toContain('Run not found');
    }
  });

  it('rejects what its schemas do not take: a count past the cap, an unknown kind, too many proposals asked', async () => {
    const run = playing();
    // The SDK answers a refusal of its own, before the tool runs.
    const invalid = 'Input validation error';
    expect(await refused('lab_get_bars', { run_id: run.id, symbol: 'AAPL', count: 1001 })).toContain(invalid);
    expect(await refused('lab_get_swings', { run_id: run.id, symbol: 'AAPL', count: 9 })).toContain(invalid);
    expect(await refused('lab_write_note', { run_id: run.id, kind: 'diary', body: 'x' })).toContain(invalid);
    expect(await refused('lab_list_proposals', { limit: 51 })).toContain(invalid);
    expect(await refused('lab_place_order', { run_id: run.id, ...order, risk_pct: 11 })).toContain(invalid);
    expect(await refused('lab_end_turn', { run_id: run.id, wake: { bars: 61 } })).toContain(invalid);
  });

  it('serves the bars folded by week, never a stock outside the universe nor one without bars', async () => {
    const run = playing();
    desk.lab.store.runs.update(run.id, { clock: day(6) });
    const weekly = json(await call('lab_get_bars', { run_id: run.id, symbol: 'AAPL', period: '1W', count: 10 })) as { bars: Bar[]; period: string };
    expect(weekly.period).toBe('1W');
    expect(weekly.bars.map((b) => b.close)).toEqual([102, 107]);
    expect((json(await call('lab_get_bars', { run_id: run.id, symbol: 'AAPL', period: '1W', count: 1 })) as { bars: Bar[] }).bars.map((b) => b.close)).toEqual([107]);
    expect((json(await call('lab_get_bars', { run_id: run.id, symbol: 'AAPL', count: 2 })) as { bars: Bar[] }).bars.map((b) => b.close)).toEqual([108, 107]);
    // Harvested under an older list, out of the universe since: not served.
    desk.lab.store.symbols.upsert({ symbol: 'ZZZZ', name: 'Gone', currency: 'USD', exchange: 'NASDAQ', minTick: 0.01 });
    desk.lab.store.bars.insert('ZZZZ', AAPL);
    expect(await refused('lab_get_bars', { run_id: run.id, symbol: 'ZZZZ' })).toContain('No bar for ZZZZ');
    // In the universe, not harvested.
    expect(await refused('lab_get_bars', { run_id: run.id, symbol: 'MSFT' })).toContain('No bar for MSFT');
  });

  it('screens the stocks at the clock: none out of the universe, failed or without bars; the changes null while the bars are too few', async () => {
    desk.lab.store.events.replace('AAPL', [{ kind: 'dividend', day: '2020-02-07', amount: 0.77 }], 0);
    const run = playing();
    desk.lab.store.runs.update(run.id, { clock: day(6) });
    desk.lab.store.symbols.upsert({ symbol: 'ZZZZ', name: 'Gone', currency: 'USD', exchange: 'NASDAQ', minTick: 0.01 });
    desk.lab.store.bars.insert('ZZZZ', AAPL);
    desk.lab.store.symbols.upsert({ symbol: 'MSFT', name: 'Microsoft', currency: 'USD', exchange: 'NASDAQ', minTick: 0.01 });
    desk.lab.store.bars.insert('MSFT', AAPL);
    desk.lab.store.symbols.failed('MSFT', 'IBKR 162');
    desk.lab.store.symbols.upsert({ symbol: 'NVDA', name: 'Nvidia', currency: 'USD', exchange: 'NASDAQ', minTick: 0.01 });
    // Harvested, then refused when harvested again from Alpaca: its bars are whole, it stays.
    desk.lab.store.symbols.harvested('AAPL', 1, 'ibkr', 'split');
    desk.lab.store.symbols.failed('AAPL', 'Alpaca answered 500');
    const screen = json(await call('lab_list_symbols', { run_id: run.id })) as { clock: string; benchmark: string; symbols: Record<string, unknown>[] };
    expect(screen.benchmark).toBe('SPY');
    expect(screen.symbols.map((s) => s.symbol)).toEqual(['AAPL']);
    // Five bars: the close of the last, no change over 20 or 60 bars yet, the range in percent, 100 M a day.
    expect(screen.symbols[0]).toMatchObject({ close: 107, change20Pct: null, change60Pct: null, liquid: true, nextReport: null, nextExDividend: '2020-02-07', bars: 5, dollarVolumeM: expect.any(Number) });
    expect(screen.symbols[0]!.adrPct).toBeGreaterThan(0);
  });

  it('computes an indicator on the lab bars, says which it does not know, and which benchmark the lab lacks', async () => {
    const run = playing();
    desk.lab.store.runs.update(run.id, { clock: day(6) });
    const asked = json(await call('lab_get_indicators', { run_id: run.id, symbol: 'AAPL', count: 2, indicators: [{ name: 'MA', params: [2] }, { name: 'MA' }, { name: 'FOO' }, { name: 'RS' }, { name: 'VRVP' }] })) as { times: string[]; indicators: Record<string, unknown>[] };
    expect(asked.times).toEqual(['2020-01-07', '2020-01-08']);
    expect(asked.indicators[0]).toMatchObject({ name: 'MA', params: [2], lines: expect.any(Object) });
    expect(asked.indicators[1]).toMatchObject({ name: 'MA', params: 'default' });
    expect(asked.indicators[2]).toMatchObject({ name: 'FOO', error: expect.stringContaining('Unknown here') });
    expect(asked.indicators[3]).toMatchObject({ name: 'RS', error: expect.stringContaining('No bar for SPY') });
    expect(asked.indicators[4]).toMatchObject({ name: 'VRVP' });
    // Against a benchmark the lab holds, on the weekly unit.
    desk.lab.store.symbols.upsert({ symbol: 'QQQ', name: 'QQQ', currency: 'USD', exchange: 'NASDAQ', minTick: 0.01 });
    desk.lab.store.bars.insert('QQQ', AAPL);
    const weekly = json(await call('lab_get_indicators', { run_id: run.id, symbol: 'AAPL', period: '1W', indicators: [{ name: 'RS', benchmark: 'QQQ' }] })) as { times: string[]; indicators: Record<string, unknown>[] };
    expect(weekly.times).toEqual(['2020-01-02', '2020-01-06']);
    expect(weekly.indicators[0]).toMatchObject({ name: 'RS', benchmark: 'QQQ' });
    expect(await refused('lab_get_indicators', { run_id: run.id, symbol: 'MSFT', indicators: [{ name: 'MA' }] })).toContain('No bar for MSFT');
  });

  it('finds the swings at three degrees, or at the thresholds asked, and none without bars', async () => {
    const run = playing();
    desk.lab.store.runs.update(run.id, { clock: day(6) });
    const degrees = json(await call('lab_get_swings', { run_id: run.id, symbol: 'AAPL' })) as { bars: number; degrees: { name: string; thresholdPct: number; swings: unknown[] }[] };
    expect(degrees.bars).toBe(5);
    expect(degrees.degrees.map((d) => d.name)).toHaveLength(3);
    const asked = json(await call('lab_get_swings', { run_id: run.id, symbol: 'AAPL', thresholds: [2, 5] })) as { degrees: { name: string; thresholdPct: number }[] };
    expect(asked.degrees).toMatchObject([{ name: 'threshold 1', thresholdPct: 2 }, { name: 'threshold 2', thresholdPct: 5 }]);
    expect(await refused('lab_get_swings', { run_id: run.id, symbol: 'MSFT' })).toContain('No bar');
  });

  it('refuses an order on a run over, a market order with a price or a limit without one, and a stock failed or unknown to the lab', async () => {
    const run = playing();
    expect(await refused('lab_place_order', { run_id: run.id, ...order, order_type: 'MKT' })).toContain('market');
    expect(await refused('lab_place_order', { run_id: run.id, ...order, entry: undefined })).toContain('market');
    expect(await refused('lab_place_order', { run_id: run.id, ...order, symbol: 'MSFT' })).toContain('No bar for MSFT');
    desk.lab.store.symbols.failed('AAPL', 'IBKR 162');
    expect(await refused('lab_place_order', { run_id: run.id, ...order })).toContain('No bar for AAPL');
    desk.lab.store.runs.update(run.id, { status: 'done' });
    expect(await refused('lab_place_order', { run_id: run.id, ...order })).toContain('End of the history: the simulation is over.');
    expect(await refused('lab_close_position', { run_id: run.id, symbol: 'AAPL' })).toContain('End of the history: the simulation is over.');
  });

  it('changes a working order within its rules: a price or a size is needed, an entry keeps its size, an exit never grows past the position', async () => {
    const run = playing();
    const placed = json(await call('lab_place_order', { run_id: run.id, ...order })) as { bracket: string; qty: number };
    const entry = `${placed.bracket}-entry`;
    const stop = `${placed.bracket}-stop`;
    const target = `${placed.bracket}-target`;
    expect(await refused('lab_change_order', { run_id: run.id, order_id: stop })).toContain('Give a price or a quantity.');
    expect(await refused('lab_change_order', { run_id: run.id, order_id: entry, qty: 5 })).toContain('An entry’s size does not change: cancel it and place it again.');
    // Before the entry fills, an exit's size may be cut to a part of the order, never raised.
    expect(await refused('lab_change_order', { run_id: run.id, order_id: stop, qty: placed.qty + 1 })).toContain('cannot exceed 20');
    expect(json(await call('lab_change_order', { run_id: run.id, order_id: stop, qty: placed.qty - 5 }))).toMatchObject({ changed: true, order: { role: 'stop', qty: placed.qty - 5 } });
    // The target against the entry's price while it waits: under it, a losing target on a purchase.
    expect(await refused('lab_change_order', { run_id: run.id, order_id: target, price: 99 })).toMatch(/target/i);
    expect(json(await call('lab_change_order', { run_id: run.id, order_id: target, price: 115 }))).toMatchObject({ changed: true, order: { role: 'target', price: 115 } });
    // The entry itself moves without a side check.
    expect(json(await call('lab_change_order', { run_id: run.id, order_id: entry, price: 99 }))).toMatchObject({ changed: true, order: { role: 'entry', price: 99 } });
    // An order of another run is not this run's.
    const other = playing('Other');
    expect(await refused('lab_change_order', { run_id: other.id, order_id: stop, price: 96 })).toContain('Order not found');
    expect(await refused('lab_cancel_order', { run_id: other.id, order_id: stop })).toContain('Order not found');
  });

  it('refuses to price a market entry, and cancels a bracket whole from its entry, an exit alone', async () => {
    const run = playing();
    const market = json(await call('lab_place_order', { run_id: run.id, ...order, order_type: 'MKT', entry: undefined })) as { bracket: string };
    expect(await refused('lab_change_order', { run_id: run.id, order_id: `${market.bracket}-entry`, price: 101 })).toContain('market');
    expect(json(await call('lab_cancel_order', { run_id: run.id, order_id: `${market.bracket}-stop` }))).toEqual({ cancelled: [`${market.bracket}-stop`] });
    expect(json(await call('lab_cancel_order', { run_id: run.id, order_id: `${market.bracket}-entry` }))).toEqual({ cancelled: [`${market.bracket}-entry`, `${market.bracket}-target`] });
    expect(await refused('lab_cancel_order', { run_id: run.id, order_id: `${market.bracket}-entry` })).toContain('no longer working (cancelled)');
    expect(await refused('lab_change_order', { run_id: run.id, order_id: `${market.bracket}-entry`, price: 100 })).toContain('no longer working (cancelled)');
  });

  it('lists the trades by status, the stats since a version, and the run with its turn in flight', async () => {
    const run = playing();
    const before = json(await call('lab_get_run', { run_id: run.id })) as Record<string, unknown>;
    expect(before).toMatchObject({ turn: { n: 1, inFlight: true }, strategyWrittenAt: null, reviewDue: false, reviewReason: null, trades: { open: 0, closed: 0 } });
    await call('lab_write_strategy', { run_id: run.id, body: '# V1', reason: 'first' });
    // The entry fills on day 1, the target (102.5) on day 4: one trade closed under version 1.
    const placed = json(await call('lab_place_order', { run_id: run.id, ...order, order_type: 'MKT', entry: undefined, target: 102.5 })) as { bracket: string };
    await call('lab_end_turn', { run_id: run.id, wake: { bars: 3 } });
    await settle();
    const closed = json(await call('lab_list_trades', { run_id: run.id, status: 'closed' })) as { trades: { id: string; setup: string; strategyVersion: number }[] };
    expect(closed.trades).toHaveLength(1);
    expect(closed.trades[0]).toMatchObject({ setup: 'pullback', strategyVersion: 1 });
    expect(closed.trades[0]!.id.startsWith(placed.bracket)).toBe(true);
    expect((json(await call('lab_list_trades', { run_id: run.id, status: 'open' })) as { trades: unknown[] }).trades).toEqual([]);
    const since1 = json(await call('lab_get_stats', { run_id: run.id, since_version: 1 })) as { closedTrades: number; byStrategyVersion: Record<string, unknown>; bySymbol: Record<string, unknown>; equity: { bars: number } };
    expect(since1.closedTrades).toBe(1);
    expect(Object.keys(since1.byStrategyVersion)).toEqual(['v1']);
    expect(Object.keys(since1.bySymbol)).toEqual(['AAPL']);
    expect(since1.equity.bars).toBeGreaterThan(0);
    expect((json(await call('lab_get_stats', { run_id: run.id, since_version: 2 })) as { closedTrades: number }).closedTrades).toBe(0);
    const after = json(await call('lab_get_run', { run_id: run.id })) as Record<string, unknown>;
    expect(after).toMatchObject({ strategyWrittenAt: expect.any(String), trades: { closed: 1, open: 0 } });
  });

  it('measures an empty run from its capital, and shows the five latest strategies', async () => {
    const run = playing();
    const empty = json(await call('lab_get_stats', { run_id: run.id })) as { closedTrades: number; openTrades: number; equity: Record<string, number>; bySetup: object };
    expect(empty).toMatchObject({ closedTrades: 0, openTrades: 0, bySetup: {}, equity: { capital: 10_000, nav: 10_000, returnPct: 0, maxDrawdownPct: 0, bars: 0 } });
    for (let v = 1; v <= 6; v++) await call('lab_write_strategy', { run_id: run.id, body: `# V${v}`, reason: `v${v}` });
    const strategies = json(await call('lab_get_strategy', { run_id: run.id })) as { version: number; strategies: { version: number }[] };
    expect(strategies.version).toBe(6);
    expect(strategies.strategies.map((s) => s.version)).toEqual([6, 5, 4, 3, 2]);
  });

  it('keeps a drawing with its text, look and pane, removes the ids it knows, and refuses a drawing of the wrong shape', async () => {
    const run = playing();
    const drawn = json(await call('lab_draw', {
      run_id: run.id, symbol: 'AAPL',
      drawings: [
        { tool: 'simpleTag', points: [{ time: '2020-01-02', price: 95 }], text: 'Pivot' },
        { tool: 'rect', points: [{ time: '2020-01-02', price: 95 }, { time: '2020-01-03', price: 99 }], style: { extend: 'right', text: 'Zone', textAlign: 'left', textBaseline: 'top' }, pane: 'pane_rsi' },
      ],
    })) as { drawn: string[]; removed: string[] };
    expect(drawn.drawn).toHaveLength(2);
    // Drawn at the same clock: listed in no set order.
    const kept = json(await call('lab_get_drawings', { run_id: run.id, symbol: 'AAPL' })) as unknown as Record<string, unknown>[];
    const tag = kept.find((d) => d.tool === 'simpleTag');
    const rect = kept.find((d) => d.tool === 'rect');
    expect(tag).toEqual({ id: drawn.drawn[0], tool: 'simpleTag', points: [{ time: '2020-01-02', price: 95 }], text: 'Pivot' });
    expect(rect).toMatchObject({ id: drawn.drawn[1], style: { extend: 'right', text: 'Zone' }, pane: 'pane_rsi' });
    expect(rect).not.toHaveProperty('text');
    expect(json(await call('lab_draw', { run_id: run.id, symbol: 'AAPL', remove: [drawn.drawn[0], 'ghost'] }))).toEqual({ drawn: [], removed: [drawn.drawn[0]] });
    expect(json(await call('lab_get_drawings', { run_id: run.id, symbol: 'AAPL' }))).toHaveLength(1);
    expect(await refused('lab_draw', { run_id: run.id, symbol: 'AAPL', drawings: [{ tool: 'rect', points: [{ time: '2020-01-02', price: 95 }] }] })).toContain('2 point(s) expected, 1 received');
    expect(await refused('lab_draw', { run_id: run.id, symbol: 'AAPL', drawings: [{ tool: 'simpleTag', points: [{ time: 'yesterday', price: 95 }] }] })).toContain('nor YYYY-MM-DD');
  });

  it('proposes nothing without a strategy, and lists the proposals of one run or of all', async () => {
    const run = playing();
    expect(await refused('lab_propose_trade', { run_id: run.id, ...order })).toContain('Only a holdout run');
    expect(json(await call('lab_list_proposals', { run_id: run.id }))).toEqual([]);
    expect(json(await call('lab_list_proposals', {}))).toEqual([]);
  });

  it('starts a run of Hermes’ own and plays it, one at a time, the holdout only with a strategy taken over', async () => {
    expect(await refused('lab_start_run', { name: 'Validation', start_day: '2023-01-02' })).toContain('The holdout');
    const started = json(await call('lab_start_run', { name: 'Research 2', max_turns: 120, capital: 5000, base_currency: 'USD' })) as { run: { id: string; status: string; maxTurns: number; capital: number; holdout: boolean } };
    expect(started.run).toMatchObject({ status: 'playing', maxTurns: 120, capital: 5000, holdout: false });
    expect(desk.lab.store.runs.get(started.run.id)?.limits).toEqual(DEFAULT_LIMIT_CONFIG);
    // Its first turn may already have failed on the unreachable route: playing again, it blocks a second start.
    desk.lab.store.runs.update(started.run.id, { status: 'playing' });
    expect(await refused('lab_start_run', { name: 'Left' })).toContain('” is already playing: one run at a time.');
  });

  it('ends no turn on a wake that asks nothing, nor on a fill while no order waits', async () => {
    const run = playing();
    expect(await refused('lab_end_turn', { run_id: run.id, wake: {} })).toContain('A wake asks for bars, a fill or a level.');
    expect(await refused('lab_end_turn', { run_id: run.id, wake: { on_fill: true } })).toContain('No order waiting');
    expect(await refused('lab_end_turn', { run_id: run.id, wake: { levels: [] } })).toContain('A wake asks for bars, a fill or a level.');
  });

  it('backtests a rule on the run’s stocks up to its clock, keeps it, and counts it as a trial', async () => {
    desk.lab.store.symbols.upsert({ symbol: 'SPY', name: 'SPY', currency: 'USD', exchange: 'ARCA', minTick: 0.01 });
    desk.lab.store.bars.insert('SPY', AAPL);
    const run = desk.lab.player.createRun({ name: 'Research', capital: 10_000, maxTurns: 300, startDay: '2020-01-02', baseCurrency: 'EUR' }, { EUR: 1, USD: 1, HKD: 0.11 });
    desk.lab.store.runs.update(run.id, { clock: AAPL.at(-1)!.time });
    const rule = { run_id: run.id, name: 'rise', hypothesis: 'A green candle announces the next one.', entry: 'close > open', stop: 'low - 1', target_r: 1 };
    const tested = json(await call('lab_backtest', rule)) as { trial: number; result: { symbols: number; from: number; to: number }; trades: unknown[] };
    expect(tested).toMatchObject({ trial: 1, result: { symbols: 2, to: AAPL.at(-1)!.time } });
    expect(text(await call('lab_backtest', { ...rule, entry: 'close > SMB(3)' }))).toContain('Unknown name');
    expect(json(await call('lab_list_backtests', { run_id: run.id }))).toMatchObject({ total: 1, backtests: [{ name: 'rise', spec: { hypothesis: rule.hypothesis } }] });
    expect(json(await call('lab_get_stats', { run_id: run.id }))).toMatchObject({ backtests: 1, benchmark: { symbol: 'SPY' } });
  });
});
