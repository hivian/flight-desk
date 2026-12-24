import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LAB_DEFAULTS, type LabOrder } from '../../../shared/lab.ts';
import type { Bar } from '../../../shared/schemas.ts';
import { DAY_MS, deskTime } from '../../../shared/time.ts';
import { openDatabase, type Db } from '../db/database.ts';
import { createLabStore, type LabStore } from './lab-store.ts';
import { BLIND_SHIFT_MS, BLIND_UNIVERSE } from '../../../shared/lab-universe.ts';
import { createPlayer, holdoutTime, ratesFor, type Player } from './player.ts';

const DAY0 = deskTime('2020-01-02');
const day = (n: number) => DAY0 + n * DAY_MS;
const FX = { EUR: 1, USD: 0.9, HKD: 0.11 };
const NOW = Date.UTC(2026, 10, 27, 10, 0);

let db: Db;
let store: LabStore;
let player: Player;
let notify: ReturnType<typeof vi.fn<(message: string, key: string) => Promise<void>>>;
let clock = NOW;

// AIR: 100 flat, then a dip to 99.5 on day 1 (a limit at 100 fills), a run to 111 on day 2 (a target at 110 fills).
const AIR: Bar[] = [
  { time: day(0), open: 100, high: 101, low: 99, close: 100, volume: 1 },
  { time: day(1), open: 101, high: 103, low: 99.5, close: 102, volume: 1 },
  { time: day(2), open: 102, high: 111, low: 101, close: 109, volume: 1 },
  { time: day(3), open: 109, high: 110, low: 108, close: 108, volume: 1 },
  { time: day(4), open: 108, high: 109, low: 107, close: 107, volume: 1 },
];
// AAPL closes 48 then 52: a level at 50 is crossed on day 2.
const AAPL: Bar[] = [
  { time: day(0), open: 47, high: 48, low: 46, close: 47, volume: 1 },
  { time: day(1), open: 47, high: 49, low: 46, close: 48, volume: 1 },
  { time: day(2), open: 49, high: 53, low: 48, close: 52, volume: 1 },
  { time: day(3), open: 52, high: 53, low: 51, close: 52, volume: 1 },
  { time: day(4), open: 52, high: 53, low: 51, close: 51, volume: 1 },
];

const bracket = (runId: string, overrides: Partial<Record<'entry' | 'stop' | 'target', number | null>> & { orderType?: LabOrder['orderType']; qty?: number; symbol?: string; side?: LabOrder['side'] } = {}) => {
  const { entry = 100, stop = 95, target = 110, orderType = 'LMT', qty = 10, symbol = 'AIR', side = 'LONG' } = overrides;
  const id = `${runId.slice(0, 8)}-b-${store.orders.all(runId).length}`;
  const leg = (role: LabOrder['role'], price: number | null, type: LabOrder['orderType']): LabOrder => ({ id: `${id}-${role}`, symbol, currency: 'EUR', side, role, orderType: type, price, qty, bracket: id, status: 'working', placedAt: day(0), filledAt: null, decision: role === 'entry' ? { thesis: 'test', invalidation: 'test', setup: 'pullback', strategyVersion: 1, riskPct: 1, checks: [] } : null });
  store.orders.insert(runId, leg('entry', entry, orderType));
  store.orders.insert(runId, leg('stop', stop, 'STP'));
  store.orders.insert(runId, leg('target', target, 'LMT'));
  return id;
};

const settle = () => new Promise((resolve) => setImmediate(resolve));

beforeEach(() => {
  db = openDatabase(':memory:');
  store = createLabStore(db);
  store.symbols.upsert({ symbol: 'AIR', name: 'Airbus', currency: 'EUR', exchange: 'SBF', minTick: 0.01 });
  store.symbols.upsert({ symbol: 'AAPL', name: 'Apple', currency: 'USD', exchange: 'NASDAQ', minTick: 0.01 });
  store.bars.insert('AIR', AIR);
  store.bars.insert('AAPL', AAPL);
  notify = vi.fn(async () => undefined);
  clock = NOW;
  player = createPlayer({ store, now: () => clock, notify, log: () => undefined, turnTimeoutMs: 60_000 });
});

afterEach(() => {
  player.close();
  db.close();
  vi.useRealTimers();
});

const newRun = () => player.createRun({ name: 'Trial', capital: 10_000, maxTurns: 300, startDay: '2020-01-02', baseCurrency: 'EUR' }, FX);

describe('a run', () => {
  it('starts on the last bar at or before its first day, with its capital as cash and NAV', () => {
    const run = newRun();
    expect(run).toMatchObject({ clock: day(0), cash: 10_000, nav: 10_000, status: 'ready', turns: 0 });
    expect(store.equity.of(run.id)).toEqual([{ time: day(0), nav: 10_000, cash: 10_000 }]);
  });

  it('refuses to start before any bar', () => {
    expect(() => player.createRun({ name: 'Too early', capital: 10_000, maxTurns: 300, startDay: '2019-01-02', baseCurrency: 'EUR' }, FX)).toThrow(/harvest/);
  });
});

describe('a turn', () => {
  it('posts the first turn to Hermes, then ends on the wake asked and fills what the bars reach', async () => {
    const run = newRun();
    player.step(run.id);
    await settle();
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0]![0]).toContain('First turn');
    expect(notify.mock.calls[0]![1]).toBe(`lab:${run.id}:1`);
    bracket(run.id);
    const ended = player.endTurn(run.id, { onFill: true }, 'Buy AIR on a pullback');
    expect(ended).toMatchObject({ kind: 'ok', clock: day(1), status: 'paused' });
    if (ended.kind !== 'ok') return;
    expect(ended.events.map((e) => e.kind)).toEqual(['fill']);
    expect(ended.events[0]!.text).toContain('Entry AIR filled');
    const state = player.state(run.id)!;
    expect(state.run).toMatchObject({ turns: 1, clock: day(1), cash: 10_000 - 1000 - 1, status: 'paused', turnOpenedAt: null });
    expect(state.positions).toEqual([{ symbol: 'AIR', currency: 'EUR', qty: 10, avgCost: 100, marketPrice: 102 }]);
    expect(state.run.nav).toBeCloseTo(10_000 - 1001 + 1020);
    expect(state.orders.map((o) => o.role).sort()).toEqual(['stop', 'target']);
    expect(state.turn).toMatchObject({ n: 1, clockStart: day(0), clockEnd: day(1), summary: 'Buy AIR on a pullback', wake: { onFill: true } });
  });

  it('refuses to end a turn that is not open, and a wake on a fill with nothing to fill', async () => {
    const run = newRun();
    expect(player.endTurn(run.id, { bars: 1 }, null)).toMatchObject({ kind: 'refused' });
    player.step(run.id);
    await settle();
    expect(player.endTurn(run.id, { onFill: true }, null)).toMatchObject({ kind: 'refused', reason: expect.stringContaining('bars') });
    expect(player.endTurn('nope', { bars: 1 }, null)).toMatchObject({ kind: 'refused' });
  });

  it('closes the trade on the target, cancels the stop, and the trades carry the decision and the R', async () => {
    const run = newRun();
    player.step(run.id);
    await settle();
    bracket(run.id);
    player.endTurn(run.id, { onFill: true }, null);
    player.step(run.id);
    await settle();
    const ended = player.endTurn(run.id, { onFill: true }, null);
    expect(ended).toMatchObject({ kind: 'ok', clock: day(2) });
    if (ended.kind !== 'ok') return;
    expect(ended.events.map((e) => e.kind)).toEqual(['fill', 'cancelled']);
    const [trade] = player.trades(run.id);
    expect(trade).toMatchObject({ symbol: 'AIR', side: 'LONG', qty: 10, entryPrice: 100, exitPrice: 110, closedAt: day(2), commissions: 2 });
    expect(trade!.pnl).toBeCloseTo(98);
    expect(trade!.r).toBeCloseTo(98 / 50);
    expect(trade!.decision).toMatchObject({ thesis: 'test', stop: 95, target: 110 });
    expect(player.state(run.id)!.positions).toEqual([]);
    expect(store.orders.all(run.id).map((o) => o.status).sort()).toEqual(['cancelled', 'filled', 'filled']);
  });

  it('measures the R against the stop placed, not the stop raised since, kept or found back from the risk measured', async () => {
    for (const kept of [true, false]) {
      const run = newRun();
      player.step(run.id);
      await settle();
      const id = bracket(run.id);
      const entry = store.orders.bracket(run.id, id).find((leg) => leg.role === 'entry')!;
      // 10 shares from 100 to a stop at 95, on a NAV of 10 000: 0.5 % at risk; the stop then raised near the entry,
      // where the bar of the entry takes it out: a loss of a tenth of a point a share and the fees, not three R.
      const decision = { ...entry.decision!, checks: [{ kind: 'TRADE_RISK_PCT' as const, measured: 0.5, limit: 1, state: 'ok' as const }], ...(kept ? { stop: 95, target: 110 } : {}) };
      db.prepare('UPDATE lab_order SET decision_json = ? WHERE id = ?').run(JSON.stringify(decision), entry.id);
      db.prepare("UPDATE lab_order SET price = 99.9 WHERE bracket = ? AND role = 'stop'").run(id);
      player.endTurn(run.id, { onFill: true }, null);
      player.step(run.id);
      await settle();
      player.endTurn(run.id, { onFill: true }, null);
      const [trade] = player.trades(run.id);
      expect(trade!.decision!.stop).toBeCloseTo(95);
      expect(trade!.r).toBeCloseTo((-1 - 2) / 50);
      store.runs.remove(run.id);
    }
  });

  it('wakes after so many bars, on a level crossed in close, and at the end of the history', async () => {
    const run = newRun();
    player.step(run.id);
    await settle();
    expect(player.endTurn(run.id, { bars: 2 }, null)).toMatchObject({ kind: 'ok', clock: day(2) });
    player.step(run.id);
    await settle();
    expect(player.endTurn(run.id, { bars: 60, levels: [{ symbol: 'AAPL', price: 50 }] }, null)).toMatchObject({ kind: 'ok', clock: day(4), status: 'done' });
    const again = newRun();
    player.step(again.id);
    await settle();
    const hit = player.endTurn(again.id, { bars: 60, levels: [{ symbol: 'AAPL', price: 50 }] }, null);
    expect(hit).toMatchObject({ kind: 'ok', clock: day(2) });
    if (hit.kind === 'ok') expect(hit.events.map((e) => e.kind)).toEqual(['level']);
  });

  it('plays turn after turn until paused, and stops at the cap of turns', async () => {
    const run = newRun();
    store.runs.update(run.id, { maxTurns: 2 });
    player.play(run.id);
    await settle();
    expect(player.endTurn(run.id, { bars: 1 }, null)).toMatchObject({ kind: 'ok', status: 'playing' });
    await settle();
    expect(notify).toHaveBeenCalledTimes(2);
    expect(notify.mock.calls[1]![0]).toContain('turn 2 of 2');
    player.pause(run.id);
    expect(player.endTurn(run.id, { bars: 1 }, null)).toMatchObject({ kind: 'ok', status: 'paused' });
    await settle();
    expect(notify).toHaveBeenCalledTimes(2);
    player.play(run.id);
    await settle();
    expect(notify).toHaveBeenCalledTimes(2);
    expect(player.run(run.id)).toMatchObject({ status: 'paused', notice: expect.stringContaining('Cap') });
  });

  it('runs at most the cap of bars for one wake', async () => {
    const run = newRun();
    store.bars.insert('AIR', Array.from({ length: 300 }, (_, i) => ({ time: day(5 + i), open: 100, high: 101, low: 99, close: 100, volume: 1 })));
    player.step(run.id);
    await settle();
    const ended = player.endTurn(run.id, { levels: [{ symbol: 'AIR', price: 1e9 }] }, null);
    expect(ended).toMatchObject({ kind: 'ok', clock: day(LAB_DEFAULTS.maxBarsPerWake) });
    if (ended.kind === 'ok') expect(ended.events.at(-1)!.kind).toBe('cap');
  });

  it('leaves the run stuck when Hermes does not end the turn in time, or cannot be reached', async () => {
    vi.useFakeTimers();
    const run = newRun();
    player.step(run.id);
    await vi.advanceTimersByTimeAsync(0);
    clock += 61_000;
    await vi.advanceTimersByTimeAsync(61_000);
    expect(player.run(run.id)).toMatchObject({ status: 'stuck', turnOpenedAt: null, notice: expect.stringContaining('without lab_end_turn from Hermes in') });
    expect(store.turns.latest(run.id)).toMatchObject({ n: 1, endedAt: expect.any(Number) });
    notify.mockRejectedValueOnce(new Error('Hermes answered 503'));
    player.step(run.id);
    await vi.advanceTimersByTimeAsync(0);
    expect(player.run(run.id)).toMatchObject({ status: 'stuck', notice: expect.stringContaining('503') });
  });

  it('resumes a run left mid-turn after a restart, timed from when the turn opened', async () => {
    vi.useFakeTimers();
    const run = newRun();
    player.step(run.id);
    await vi.advanceTimersByTimeAsync(0);
    player.close();
    const restarted = createPlayer({ store, now: () => clock, notify, log: () => undefined, turnTimeoutMs: 60_000 });
    restarted.resume();
    clock += 61_000;
    await vi.advanceTimersByTimeAsync(61_000);
    expect(restarted.run(run.id)).toMatchObject({ status: 'stuck' });
    restarted.close();
  });

  it('counts the day for the guard: entries placed and the realized of the trades closed on it', async () => {
    const run = newRun();
    player.step(run.id);
    await settle();
    bracket(run.id);
    expect(player.dayFigures(run.id, day(0))).toEqual({ tradesToday: 1, dayPnl: 0 });
    player.endTurn(run.id, { bars: 2 }, null);
    expect(player.dayFigures(run.id, day(2)).dayPnl).toBeCloseTo(98);
  });
});

describe('the second pass', () => {
  it('pays a dividend on its ex-date to a long held, stops at the run\'s last day, and takes a strategy over for a counter-test', async () => {
    store.events.replace('AIR', [{ kind: 'dividend', day: '2020-01-04', amount: 2 }, { kind: 'report', day: '2020-01-20', amount: null }], 0);
    const run = newRun();
    player.step(run.id);
    await settle();
    bracket(run.id);
    player.endTurn(run.id, { onFill: true }, null);
    player.step(run.id);
    await settle();
    // Day 2 fills the target: the position is gone before the ex-date on day 3. Hold instead: a target far away.
    const held = newRun();
    player.step(held.id);
    await settle();
    bracket(held.id, { target: 500 });
    player.endTurn(held.id, { onFill: true }, null);
    player.step(held.id);
    await settle();
    const ended = player.endTurn(held.id, { bars: 2 }, null);
    expect(ended).toMatchObject({ kind: 'ok', clock: day(3) });
    if (ended.kind !== 'ok') return;
    expect(ended.events.map((e) => e.kind)).toEqual(['dividend']);
    expect(ended.events[0]!.text).toContain('Dividend AIR');
    expect(player.run(held.id)!.cash).toBeCloseTo(10_000 - 1000 - 1 + 20);
    player.step(held.id);
    await settle();
    player.createRun({ name: 'Short', capital: 5000, maxTurns: 10, startDay: '2020-01-02', endDay: '2020-01-04', baseCurrency: 'USD' }, FX);
    const short = player.runs().find((r) => r.name === 'Short')!;
    expect(short).toMatchObject({ baseCurrency: 'USD', endTime: deskTime('2020-01-04') });
    expect(short.fxToBase.USD).toBe(1);
    expect(short.fxToBase.EUR).toBeCloseTo(1 / 0.9);
    player.step(short.id);
    await settle();
    expect(player.endTurn(short.id, { bars: 10 }, null)).toMatchObject({ kind: 'ok', clock: day(2), status: 'done' });
    expect(player.run(short.id)!.notice).toContain('Last day');
    store.strategy.write(run.id, { version: 1, writtenAt: day(0), body: '# V1', reason: 'first' });
    const again = player.createRun({ name: 'Counter-test', capital: 10_000, maxTurns: 300, startDay: '2020-01-02', baseCurrency: 'EUR', fromRun: { runId: run.id, version: 1 } }, FX);
    expect(again.strategyVersion).toBe(1);
    expect(store.strategy.latest(again.id)).toMatchObject({ version: 1, body: '# V1', reason: expect.stringContaining('taken over') });
    expect(() => player.createRun({ name: 'Nope', capital: 1, maxTurns: 1, startDay: '2020-01-02', baseCurrency: 'EUR', fromRun: { runId: run.id, version: 9 } }, FX)).toThrow(/not found/);
  });

  it('asks for a review once enough trades closed under a version, until a review note is written', async () => {
    const run = newRun();
    store.strategy.write(run.id, { version: 1, writtenAt: day(0) - 1, body: '# V1', reason: 'first' });
    store.runs.update(run.id, { strategyVersion: 1, maxTurns: 1000 });
    expect(player.reviewDue(run.id)).toBeNull();
    // As many closed trades under the version as a review waits for: fills in and out, written straight to the ledger.
    const due = day(1) + 2 * LAB_DEFAULTS.reviewEveryTrades - 1;
    for (let i = 0; i < LAB_DEFAULTS.reviewEveryTrades; i++) {
      store.fills.insert(run.id, { execId: `in-${i}`, orderId: `o-${i}`, bracket: `b-${i}`, role: 'entry', symbol: 'AIR', currency: 'EUR', side: 'BUY', qty: 1, price: 100, executedAt: day(1) + 2 * i, fxToBase: 1, commission: 1 });
      store.fills.insert(run.id, { execId: `out-${i}`, orderId: `o-${i}-t`, bracket: `b-${i}`, role: 'target', symbol: 'AIR', currency: 'EUR', side: 'SELL', qty: 1, price: 101, executedAt: day(1) + 2 * i + 1, fxToBase: 1, commission: 1 });
    }
    expect(player.reviewDue(run.id)).toMatchObject({ reason: 'trades', since: due });
    expect(player.state(run.id)!.reviewDue).toBe(true);
    store.notes.write(run.id, { id: 'n1', writtenAt: due - 1, kind: 'review', body: 'too early' });
    expect(player.reviewDue(run.id)).not.toBeNull();
    store.notes.write(run.id, { id: 'n2', writtenAt: due, kind: 'review', body: 'reviewed' });
    expect(player.reviewDue(run.id)).toBeNull();
  });

  it('plays the events known at its creation only: a dividend harvested since is not paid, one read again keeps its time', async () => {
    store.events.replace('AIR', [{ kind: 'report', day: '2020-01-20', amount: null }], 0);
    const held = newRun();
    expect(held.companyEvents).toBe(true);
    // Harvested after the run began: AIR's dividend of day 3, its report read again with it.
    store.events.replace('AIR', [{ kind: 'dividend', day: '2020-01-04', amount: 2 }, { kind: 'report', day: '2020-01-20', amount: null }], clock + 1);
    expect(store.events.of('AIR').map((event) => [event.kind, event.knownAt])).toEqual([['dividend', clock + 1], ['report', 0]]);
    player.step(held.id);
    await settle();
    bracket(held.id, { target: 500 });
    player.endTurn(held.id, { onFill: true }, null);
    player.step(held.id);
    await settle();
    const ended = player.endTurn(held.id, { bars: 2 }, null);
    expect(ended).toMatchObject({ kind: 'ok', clock: day(3) });
    if (ended.kind !== 'ok') return;
    expect(ended.events).toEqual([]);
    expect(player.run(held.id)!.cash).toBeCloseTo(10_000 - 1000 - 1);
  });

  it('finds the run that plays a version\'s holdout, the copy taking its rules, and none once a new version is written', () => {
    const h0 = deskTime('2023-01-03');
    store.bars.insert('AIR', [0, 1, 2].map((i) => ({ time: h0 + i * DAY_MS, open: 100, high: 101, low: 99, close: 100, volume: 1 })));
    const run = newRun();
    expect(player.proof(run.id)).toBeNull();
    const rules = [{ setup: 'pullback', entry: 'Limit on the return to the 20-day average', stop: 'Below the last low' }];
    store.strategy.write(run.id, { version: 1, writtenAt: day(0), body: '# V1', reason: 'first', rules });
    expect(player.proof(run.id)).toEqual({ record: { version: 1, writtenAt: day(0), closed: 0, maxDrawdownPct: 0 }, holdout: null });

    const holdout = player.createRun({ name: 'Validation', capital: 10_000, maxTurns: 300, startDay: '2023-01-03', baseCurrency: 'EUR', fromRun: { runId: run.id, version: 1 } }, FX);
    expect(holdout.holdout).toBe(true);
    expect(store.strategy.latest(holdout.id)).toMatchObject({ version: 1, rules });
    expect(player.proof(run.id)!.holdout).toMatchObject({ runId: holdout.id, name: 'Validation', status: 'ready', self: false, returnPct: 0, record: { version: 1, closed: 0 } });
    expect(player.proof(holdout.id)!.holdout).toMatchObject({ runId: holdout.id, self: true });

    store.strategy.write(run.id, { version: 2, writtenAt: day(1), body: '# V2', reason: 'second' });
    expect(player.proof(run.id)).toMatchObject({ record: { version: 2 }, holdout: null });
  });

  it('asks for a review when the NAV fell five percent since the version', () => {
    const run = newRun();
    store.strategy.write(run.id, { version: 1, writtenAt: day(0), body: '# V1', reason: 'first' });
    store.equity.record(run.id, { time: day(1), nav: 10_000, cash: 10_000 });
    store.equity.record(run.id, { time: day(2), nav: 9_400, cash: 9_400 });
    expect(player.reviewDue(run.id)).toMatchObject({ reason: 'drawdown', since: day(2) });
  });
});

describe('a run pinned to the bars it was made on', () => {
  // The same days harvested again from Alpaca, 10 higher: a limit at 100 on AIR, reached on IBKR's day 1 (low 99.5),
  // never on them.
  const higher = (bars: Bar[]) => bars.map((bar) => ({ ...bar, open: bar.open + 10, high: bar.high + 10, low: bar.low + 10, close: bar.close + 10 }));
  const harvestAgain = () => {
    for (const [symbol, bars] of [['AIR', AIR], ['AAPL', AAPL]] as const) store.bars.harvest(symbol, higher(bars), { at: 2, source: 'alpaca', adjustment: 'split', replace: true });
  };

  it('plays on, values and charts its trades on them, archived, once the stocks are harvested again; a run made since takes the new ones', async () => {
    store.symbols.harvested('AIR', 1, 'ibkr', 'split');
    store.symbols.harvested('AAPL', 1, 'ibkr', 'split');
    const run = newRun();
    expect(run).toMatchObject({ barSource: 'ibkr', companyEvents: false });
    player.step(run.id);
    await settle();
    bracket(run.id, { target: 500 });
    harvestAgain();
    expect(player.endTurn(run.id, { onFill: true }, null)).toMatchObject({ kind: 'ok', clock: day(1) });
    expect(player.state(run.id)!.positions).toEqual([{ symbol: 'AIR', currency: 'EUR', qty: 10, avgCost: 100, marketPrice: 102 }]);
    expect(player.tradesInFull(run.id)[0]!.excursion).toEqual({ bars: 1, adverse: 0.5, favourable: 3 });
    expect(newRun()).toMatchObject({ barSource: 'alpaca', clock: day(0) });
  });

  it('is not made while a harvest moves the stocks, takes the source most are on after one failed on a few, and does not resume on other bars once its own are gone', () => {
    for (const symbol of ['MSFT', 'NVDA']) store.symbols.upsert({ symbol, name: symbol, currency: 'USD', exchange: 'NASDAQ', minTick: 0.01 });
    store.symbols.harvested('AAPL', 1, 'alpaca', 'split');
    store.symbols.harvested('MSFT', 1, 'alpaca', 'split');
    store.symbols.harvested('NVDA', 1, 'ibkr', 'split');
    store.harvestLock.held = true;
    expect(() => newRun()).toThrow(/Bars from two sources in the lab \(.*\): let the harvest finish before starting a run\./);
    store.harvestLock.held = false;
    expect(newRun()).toMatchObject({ barSource: 'alpaca' });
    const run = newRun();
    db.prepare("UPDATE lab_run SET bar_source = 'simulated' WHERE id = ?").run(run.id);
    expect(player.play(run.id)).toMatchObject({ status: 'ready', notice: expect.stringContaining('simulated') });
    expect(notify).not.toHaveBeenCalled();
  });
});

describe('ratesFor', () => {
  it('keeps the euro rates for a run in euros, and turns them into dollar rates for a run in dollars', () => {
    expect(ratesFor('EUR', FX)).toEqual(FX);
    const usd = ratesFor('USD', FX);
    expect(usd.USD).toBe(1);
    expect(usd.EUR).toBeCloseTo(1 / 0.9);
    expect(usd.HKD).toBeCloseTo(0.11 / 0.9);
  });

  it('stops a research run at the holdout’s eve, whatever its last day', () => {
    expect(newRun().endTime).toBe(deskTime(LAB_DEFAULTS.holdoutFrom) - 1);
    const asked = player.createRun({ name: 'Short', capital: 10_000, maxTurns: 300, startDay: '2020-01-02', endDay: '2020-06-30', baseCurrency: 'EUR' }, FX);
    expect(asked.endTime).toBe(deskTime('2020-06-30'));
    expect(asked).toMatchObject({ holdout: false, blind: false, benchmark: 'SPY', benchmarkNav: null });
  });

  it('plays a blind run on the aliases: prices from 100, dates moved on, no ISIN, its own era and holdout', () => {
    store.symbols.harvested('AAPL', 1, 'ibkr', 'split');
    const run = player.createRun({ name: 'Blind', capital: 10_000, maxTurns: 300, startDay: '2020-01-02', baseCurrency: 'EUR', blind: true }, FX);
    const alias = BLIND_UNIVERSE.find((item) => item.source === 'AAPL')!.symbol;
    expect(run).toMatchObject({ blind: true, holdout: false, benchmark: 'MARCHE', clock: day(0) + BLIND_SHIFT_MS, endTime: holdoutTime(true) - 1 });
    expect(store.symbols.get(alias)).toMatchObject({ isin: null, bars: 5 });
    expect(store.barsOf('ibkr').upTo(alias, run.clock, 5)).toEqual([expect.objectContaining({ time: day(0) + BLIND_SHIFT_MS, close: 100 })]);
    // AIR is no stock of the universe: it has no alias; the real run's clock never steps into the blind era.
    expect(store.symbols.get('AIR')!.bars).toBe(5);
    expect(store.barsOf('ibkr').nextTime({ from: 0, to: day(0) + BLIND_SHIFT_MS - 1e9 }, day(4))).toBeNull();
    player.step(run.id);
    expect(notify.mock.calls[0]![0]).toContain('Blind run');
  });
});
