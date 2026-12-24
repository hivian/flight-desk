import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { API } from '../../../shared/api.ts';
import type { HarvestStatus, LabRun, LabState, LabSymbol } from '../../../shared/lab.ts';
import { LAB_UNIVERSE } from '../../../shared/lab-universe.ts';
import type { Bar, Drawing, TradeSummary } from '../../../shared/schemas.ts';
import { DAY_MS, deskTime } from '../../../shared/time.ts';
import { fakeSimulation } from '../testing/fake-alpaca.ts';
import { IbkrDouble } from '../testing/ibkr-double.ts';
import { openDatabase, type Db } from '../db/database.ts';
import { createDesk } from '../desk.ts';
import { buildServer } from '../server.ts';
import { SIMULATED_NOW } from '../test-fixtures.ts';

const DAY0 = deskTime('2020-01-02');
const day = (n: number) => DAY0 + n * DAY_MS;
const AAPL: Bar[] = Array.from({ length: 6 }, (_, i) => ({ time: day(i), open: 100 + i, high: 102 + i, low: 99 + i, close: 101 + i, volume: 1 }));

let db: Db;
let labDb: Db;
let desk: ReturnType<typeof createDesk>;
let app: ReturnType<typeof buildServer>;

beforeEach(() => {
  db = openDatabase(':memory:');
  labDb = openDatabase(':memory:');
  desk = createDesk(db, new IbkrDouble({ now: () => SIMULATED_NOW, tickMs: 0 }), () => SIMULATED_NOW, { lab: labDb, labOn: true });
  app = buildServer({ ...desk, allowedHosts: new Set(['localhost']), logger: false });
});
afterEach(async () => {
  await app.close();
  db.close();
  labDb.close();
});

const seedBars = () => {
  desk.lab.store.symbols.upsert({ symbol: 'AAPL', name: 'Apple', currency: 'USD', exchange: 'NASDAQ', minTick: 0.01 });
  desk.lab.store.bars.insert('AAPL', AAPL);
};
const runs = `${API.lab}/runs`;

describe('the lab routes', () => {
  it('refuses to harvest from the live account', async () => {
    await app.close();
    const live = new IbkrDouble({ now: () => SIMULATED_NOW, tickMs: 0 });
    const paper = live.account.bind(live);
    Object.assign(live, { account: () => ({ ...paper(), mode: 'live' as const }) });
    app = buildServer({ ...createDesk(db, live, () => SIMULATED_NOW, { lab: labDb, labOn: true }), allowedHosts: new Set(['localhost']), logger: false });
    const refused = await app.inject({ method: 'POST', url: `${API.lab}/harvest` });
    expect(refused.statusCode).toBe(409);
    expect((await app.inject({ method: 'GET', url: `${API.lab}/harvest` })).json<HarvestStatus>().running).toBe(false);
  });

  it('harvests from Alpaca on any account once its keys are set, never the Simulation’s bars, and replaces only when no run plays', async () => {
    await app.close();
    const { broker: sim } = await fakeSimulation({ now: () => SIMULATED_NOW });
    app = buildServer({ ...createDesk(db, sim, () => SIMULATED_NOW, { lab: labDb, labOn: true }), allowedHosts: new Set(['localhost']), logger: false });
    const refused = await app.inject({ method: 'POST', url: `${API.lab}/harvest` });
    expect(refused.statusCode).toBe(409);
    expect(refused.json<{ error: string }>().error).toMatch(/Without Alpaca's keys, the harvest runs from the paper account: add them in Settings › Data\./);
    expect((await app.inject({ method: 'POST', url: `${API.lab}/harvest`, payload: { replace: true } })).statusCode).toBe(409);

    await app.close();
    const keyed = createDesk(db, sim, () => SIMULATED_NOW, { lab: labDb, labOn: true, alpacaDaily: () => async () => AAPL });
    app = buildServer({ ...keyed, allowedHosts: new Set(['localhost']), logger: false });
    keyed.lab.store.symbols.upsert({ symbol: 'AAPL', name: 'Apple', currency: 'USD', exchange: 'NASDAQ', minTick: 0.01 });
    keyed.lab.store.symbols.harvested('AAPL', 1, 'ibkr', 'split');
    labDb.prepare("INSERT INTO lab_run (id, name, created_at, capital, base_currency, fx_json, start_time, clock, status, max_turns, limits_json, cash) VALUES ('p', 'Joue', 1, 1, 'USD', '{}', 0, 0, 'playing', 1, '{}', 1)").run();
    const playing = await app.inject({ method: 'POST', url: `${API.lab}/harvest`, payload: { replace: true } });
    expect(playing.statusCode).toBe(409);
    expect(playing.json<{ error: string }>().error).toMatch(/pause/);
    const started = await app.inject({ method: 'POST', url: `${API.lab}/harvest` });
    expect(started.json<HarvestStatus>()).toMatchObject({ running: true, source: 'alpaca', sources: ['ibkr'] });
    await vi.waitFor(async () => expect((await app.inject({ method: 'GET', url: `${API.lab}/harvest` })).json<HarvestStatus>()).toMatchObject({ running: false, sources: ['alpaca', 'ibkr'] }));
    sim.close();
  });

  it('lists the universe with what is harvested, and the harvest status', async () => {
    const symbols = (await app.inject({ method: 'GET', url: `${API.lab}/symbols` })).json<LabSymbol[]>();
    expect(symbols).toHaveLength(LAB_UNIVERSE.length);
    expect(symbols.find((s) => s.symbol === 'AAPL')).toMatchObject({ bars: 0, harvestedAt: null });
    seedBars();
    expect((await app.inject({ method: 'GET', url: `${API.lab}/symbols` })).json<LabSymbol[]>().find((s) => s.symbol === 'AAPL')).toMatchObject({ bars: 6, from: day(0), to: day(5) });
    expect((await app.inject({ method: 'GET', url: `${API.lab}/harvest` })).json<HarvestStatus>()).toMatchObject({ running: false, done: 0, total: LAB_UNIVERSE.length });
  });

  it('refuses a run before any bar, then creates one with the defaults and reads it back', async () => {
    const refused = await app.inject({ method: 'POST', url: runs, payload: { name: 'Trial' } });
    expect(refused.statusCode).toBe(409);
    seedBars();
    const created = await app.inject({ method: 'POST', url: runs, payload: { name: 'Trial' } });
    expect(created.statusCode).toBe(201);
    const run = created.json<LabRun>();
    expect(run).toMatchObject({ name: 'Trial', capital: 10_000, maxTurns: 300, clock: day(0), status: 'ready', nav: 10_000, cash: 10_000, limits: { limits: { TRADE_RISK_PCT: 1 } } });
    expect((await app.inject({ method: 'GET', url: runs })).json<LabRun[]>()).toHaveLength(1);
    const state = (await app.inject({ method: 'GET', url: `${runs}/${run.id}` })).json<LabState>();
    expect(state).toMatchObject({ run: { id: run.id }, positions: [], orders: [], events: [], strategy: null, turn: null });
    expect((await app.inject({ method: 'GET', url: `${runs}/${run.id}/bars?symbol=AAPL` })).json<Bar[]>()).toEqual([AAPL[0]]);
    expect((await app.inject({ method: 'GET', url: `${runs}/${run.id}/trades` })).json<TradeSummary[]>()).toEqual([]);
    expect((await app.inject({ method: 'GET', url: `${runs}/${run.id}/equity` })).json()).toEqual([{ time: day(0), nav: 10_000, cash: 10_000 }]);
    expect((await app.inject({ method: 'GET', url: `${runs}/nope` })).statusCode).toBe(404);
  });

  it('lists the notes of the kinds asked, newest first, the turns’ apart from the reviews and lessons', async () => {
    seedBars();
    const run = (await app.inject({ method: 'POST', url: runs, payload: { name: 'Trial' } })).json<LabRun>();
    const note = (id: string, kind: 'turn' | 'review' | 'lesson', at: number) => desk.lab.store.notes.write(run.id, { id, writtenAt: at, kind, body: id });
    note('t1', 'turn', 1);
    note('r1', 'review', 2);
    note('t2', 'turn', 3);
    note('l1', 'lesson', 4);
    const ids = async (query: string) => (await app.inject({ method: 'GET', url: `${runs}/${run.id}/notes${query}` })).json<{ id: string }[]>().map((n) => n.id);
    expect(await ids('')).toEqual(['l1', 't2', 'r1', 't1']);
    expect(await ids('?kind=review,lesson')).toEqual(['l1', 'r1']);
    expect(await ids('?kind=turn&limit=1')).toEqual(['t2']);
    expect((await app.inject({ method: 'GET', url: `${runs}/${run.id}/notes?kind=memo` })).statusCode).toBe(400);
  });

  it('serves the bars around a trade never past the clock, the drawings tied to a trade, and the strategy\'s way to proof', async () => {
    seedBars();
    const run = (await app.inject({ method: 'POST', url: runs, payload: { name: 'Trial' } })).json<LabRun>();
    desk.lab.store.runs.update(run.id, { clock: day(3) });
    const times = async (query: string) => (await app.inject({ method: 'GET', url: `${runs}/${run.id}/bars?symbol=AAPL${query}` })).json<Bar[]>().map((bar) => bar.time);
    expect(await times(`&from=${day(1)}&to=${day(5)}`)).toEqual([day(1), day(2), day(3)]);
    expect(await times(`&from=${day(2)}`)).toEqual([day(2), day(3)]);
    expect(await times('&count=2')).toEqual([day(2), day(3)]);

    const drawing = (id: string): Drawing => ({ id, symbol: 'AAPL', tool: 'horizontalRayLine', points: [{ timestamp: day(1), value: 100 }], text: null });
    desk.lab.store.drawings.insert(run.id, drawing('d1'), day(1), 'b1');
    desk.lab.store.drawings.insert(run.id, drawing('d2'), day(1));
    const ids = async (query: string) => (await app.inject({ method: 'GET', url: `${runs}/${run.id}/drawings?${query}` })).json<{ id: string }[]>().map((d) => d.id);
    expect(await ids('bracket=b1')).toEqual(['d1']);
    expect((await ids('symbol=AAPL')).toSorted()).toEqual(['d1', 'd2']);
    expect((await app.inject({ method: 'GET', url: `${runs}/${run.id}/drawings` })).statusCode).toBe(400);

    // No strategy yet: nothing to prove. Then a research version, its holdout not played.
    const proof = async (id = run.id) => app.inject({ method: 'GET', url: `${runs}/${id}/proof` });
    expect((await proof()).json()).toBeNull();
    desk.lab.store.strategy.write(run.id, { version: 1, writtenAt: day(0), body: '# V1', reason: 'first' });
    expect((await proof()).json()).toEqual({ record: { version: 1, writtenAt: day(0), closed: 0, maxDrawdownPct: 0 }, holdout: null });
    expect((await proof('nope')).statusCode).toBe(404);
  });

  it('changes the cap and the limits, pauses a run that cannot reach Hermes, and deletes it', async () => {
    seedBars();
    const run = (await app.inject({ method: 'POST', url: runs, payload: { name: 'Trial', capital: 5000, maxTurns: 10 } })).json<LabRun>();
    const changed = await app.inject({ method: 'PATCH', url: `${runs}/${run.id}`, payload: { maxTurns: 20, limits: { ...run.limits.limits, TRADE_RISK_PCT: 0.5 } } });
    expect(changed.json<LabRun>()).toMatchObject({ maxTurns: 20, limits: { limits: { TRADE_RISK_PCT: 0.5, POSITION_PCT: 20 } } });
    expect((await app.inject({ method: 'PATCH', url: `${runs}/${run.id}`, payload: { maxTurns: 0 } })).statusCode).toBe(400);
    // No trader route in these settings: the turn cannot be posted, the run says so.
    expect((await app.inject({ method: 'POST', url: `${runs}/${run.id}/step` })).json<LabRun>().status).toBe('playing');
    await new Promise((resolve) => setImmediate(resolve));
    expect((await app.inject({ method: 'GET', url: `${runs}/${run.id}` })).json<LabState>().run).toMatchObject({ status: 'stuck', notice: expect.stringContaining('route') });
    expect((await app.inject({ method: 'POST', url: `${runs}/${run.id}/pause` })).json<LabRun>().status).toBe('stuck');
    expect((await app.inject({ method: 'DELETE', url: `${runs}/${run.id}` })).statusCode).toBe(204);
    expect((await app.inject({ method: 'GET', url: runs })).json<LabRun[]>()).toEqual([]);
  });
});
