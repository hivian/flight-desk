import { describe, expect, it } from 'vitest';
import type { LabDecision, LabOrder, LabOrderChange } from '../../../shared/lab.ts';
import type { Bar } from '../../../shared/schemas.ts';
import type { LabFill } from './lab-store.ts';
import { labTradeDetail, type DetailInput, type Planned } from './trade-detail.ts';

const day = (d: number) => Date.UTC(2024, 2, d);
const TICK = 0.01;
const decision = (extra: Partial<LabDecision> = {}): LabDecision => ({
  thesis: 'Repli sur la moyenne 20', invalidation: 'Clôture sous 95', setup: 'Pullback', strategyVersion: 2, riskPct: 1,
  checks: [{ kind: 'TRADE_RISK_PCT', measured: 0.98, limit: 1, state: 'near' }], ...extra,
});
const leg = (bracket: string, role: LabOrder['role'], orderType: LabOrder['orderType'], price: number | null, qty: number, placedAt: number, extra: Partial<LabOrder> = {}): LabOrder => ({
  id: `${bracket}-${role}`, symbol: 'AIR', currency: 'EUR', side: 'LONG', role, orderType, price, qty, bracket, status: 'working', placedAt, filledAt: null, decision: null, ...extra,
});
const fill = (order: LabOrder, side: 'BUY' | 'SELL', qty: number, price: number, at: number): LabFill => ({
  execId: `${order.id}.${at}`, permId: 0, orderRef: order.bracket, symbol: 'AIR', currency: 'EUR', side, qty, price, executedAt: at, fxToBase: 1, commission: 3, orderId: order.id, bracket: order.bracket, role: order.role,
});
const bar = (time: number, low: number, high: number): Bar => ({ time, open: low, high, low, close: high, volume: 1000 });
const placed = (price: number): Planned => ({ price, source: 'placed' });

type Case = { legs: LabOrder[]; fills: LabFill[]; changes?: LabOrderChange[]; planned?: Record<string, { stop: Planned; target: Planned }>; closedAt: number | null; entryPrice?: number; qty?: number; side?: 'LONG' | 'SHORT'; bars?: Bar[]; runDone?: boolean; stop?: number | null };
const detail = (c: Case) => {
  const input: DetailInput = {
    trade: { side: c.side ?? 'LONG', openedAt: c.fills[0]!.executedAt, closedAt: c.closedAt, entryPrice: c.entryPrice ?? 100, maxQty: c.qty ?? 20, entryFxToBase: 1, execIds: c.fills.map((f) => f.execId) },
    fills: c.fills,
    changes: c.changes ?? [],
    legs: c.legs,
    planned: (bracket) => c.planned?.[bracket] ?? { stop: placed(95), target: placed(115) },
    stop: c.stop === undefined ? 95 : c.stop,
    bars: c.bars ?? [],
    tick: TICK,
    runDone: c.runDone ?? false,
    navAt: (time) => (time === day(1) ? 10_200 : null),
    lastClose: (time) => (time === day(1) ? 99.5 : null),
    turnAt: (clock) => ({ n: clock === day(7) ? 4 : 0, summary: 'Momentum perdu', notes: ['Je clôture avant le rapport.'] }),
  };
  return labTradeDetail(input);
};

describe('a lab trade in full', () => {
  it('reads its plan from its entry order and keeps each stop move with its session, then the stop hit', () => {
    const entry = leg('b1', 'entry', 'LMT', 100, 20, day(1), { decision: decision({ stop: 95, target: 115 }) });
    const stop = leg('b1', 'stop', 'STP', 104, 20, day(1));
    const target = leg('b1', 'target', 'LMT', 115, 20, day(1));
    const changes: LabOrderChange[] = [
      { orderId: stop.id, at: day(5), change: 'price', before: 95, after: 100 },
      { orderId: stop.id, at: day(8), change: 'price', before: 100, after: 104 },
      { orderId: target.id, at: day(10), change: 'cancel', before: null, after: null },
    ];
    const result = detail({ legs: [entry, stop, target], fills: [fill(entry, 'BUY', 20, 100, day(2)), fill(stop, 'SELL', 20, 103.99, day(10))], changes, closedAt: day(10), bars: [bar(day(2), 97, 103), bar(day(10), 99, 109)] });

    expect(result.plan).toMatchObject({ placedAt: day(1), orderType: 'LMT', entry: 100, reference: 100, qty: 20, stop: 95, stopSource: 'placed', target: 115, targetSource: 'placed', riskAsked: 1, riskPct: 0.98, riskLimit: 1, nav: 10_200, setup: 'Pullback', strategyVersion: 2 });
    expect(result.steps.map((step) => [step.kind, step.at, step.kind === 'change' ? `${step.role} ${step.change} ${step.before}→${step.after}` : step.kind === 'fill' ? `${step.role} ${step.price}` : ''])).toEqual([
      ['placed', day(1), ''],
      ['fill', day(2), 'entry 100'],
      ['change', day(5), 'stop price 95→100'],
      ['change', day(8), 'stop price 100→104'],
      ['fill', day(10), 'stop 103.99'],
      ['change', day(10), 'target cancel null→null'],
    ]);
    // A stop filled at its price slipped by a tick: the slippage said, no gap.
    expect(result.steps[4]).toMatchObject({ orderType: 'STP', orderPrice: 104, slippage: TICK, gap: false, partial: false, commission: 3 });
    expect(result.exit).toBe('stop');
    expect(result.bracket).toBe('b1');
    expect(result.risk).toBe(100);
    expect(result.slippage).toBeCloseTo(0.2);
    expect(result.excursion).toEqual({ bars: 2, adverse: 3, favourable: 9 });
    expect(result.changesFrom).toBeNull();
    expect(result.closeTurn).toBeNull();
  });

  it('marks an add and a partial exit, then the close Hermes sent, with the turn he sent it in', () => {
    const entry = leg('b1', 'entry', 'LMT', 50, 10, day(1), { decision: decision() });
    const target = leg('b1', 'target', 'LMT', 55, 10, day(1));
    const add = leg('b2', 'entry', 'MKT', null, 10, day(3), { decision: decision() });
    const close = leg('close-x', 'target', 'MKT', null, 10, day(7));
    const result = detail({
      legs: [entry, target, add, close],
      fills: [fill(entry, 'BUY', 10, 50, day(2)), fill(add, 'BUY', 10, 52.01, day(4)), fill(target, 'SELL', 10, 55, day(6)), fill(close, 'SELL', 10, 54.95, day(8))],
      closedAt: day(8), entryPrice: 51, stop: 48,
      planned: { b1: { stop: placed(48), target: placed(55) }, b2: { stop: placed(48), target: null } },
    });
    expect(result.steps.map((step) => step.kind === 'fill' ? `fill ${step.role}${step.add ? ' add' : ''}${step.partial ? ' partial' : ''}${step.close ? ' close' : ''}` : step.kind)).toEqual([
      'placed', 'fill entry', 'placed', 'fill entry add', 'fill target partial', 'close', 'fill target close',
    ]);
    // At the market, the tick of slippage is always charged; a limit at its price, none.
    expect(result.steps.filter((step) => step.kind === 'fill').map((step) => step.slippage)).toEqual([0, TICK, 0, TICK]);
    expect(result.exit).toBe('closed');
    expect(result.closeTurn).toEqual({ n: 4, summary: 'Momentum perdu', notes: ['Je clôture avant le rapport.'] });
    expect(result.plan?.reference).toBe(50);
  });

  it('shows a move made before the changes were kept undated, its plan level flagged rebuilt, and a target filled past its price', () => {
    const entry = leg('b1', 'entry', 'MKT', null, 20, day(1), { decision: decision() });
    const stop = leg('b1', 'stop', 'STP', 98, 20, day(1));
    const target = leg('b1', 'target', 'LMT', 110, 20, day(1));
    const changes: LabOrderChange[] = [stop, target, entry].map((order) => ({ orderId: order.id, at: day(3), change: 'log_start', before: null, after: null }));
    const result = detail({
      legs: [entry, stop, target],
      fills: [fill(entry, 'BUY', 20, 99.51, day(2)), fill(target, 'SELL', 20, 111, day(9))],
      changes, closedAt: day(9), entryPrice: 99.51,
      planned: { b1: { stop: { price: 95.2, source: 'risk' }, target: { price: 110, source: 'order' } } },
    });
    expect(result.plan).toMatchObject({ entry: null, reference: 99.5, stop: 95.2, stopSource: 'risk', target: 110, targetSource: 'order' });
    const undated = result.steps.filter((step) => step.kind === 'change');
    expect(undated).toEqual([{ kind: 'change', at: null, role: 'stop', change: 'price', before: 95.2, after: 98, rebuilt: true }]);
    // Undated, it sits after the entry's fill, before what came later.
    expect(result.steps.map((step) => step.kind)).toEqual(['placed', 'fill', 'change', 'fill']);
    expect(result.steps.at(-1)).toMatchObject({ role: 'target', gap: true, slippage: 0 });
    expect(result.exit).toBe('target');
    expect(result.changesFrom).toBe(day(3));
  });

  it('says a stop filled at the open past it, and a trade still open at the clock or at the run’s end', () => {
    const entry = leg('b1', 'entry', 'LMT', 100, 20, day(1), { decision: decision({ stop: 95, target: 115 }) });
    const stop = leg('b1', 'stop', 'STP', 95, 20, day(1));
    const gapped = detail({ legs: [entry, stop], fills: [fill(entry, 'BUY', 20, 100, day(2)), fill(stop, 'SELL', 20, 93, day(4))], closedAt: day(4) });
    expect(gapped.steps.at(-1)).toMatchObject({ role: 'stop', gap: true, slippage: 0 });
    expect(gapped.exit).toBe('stop');

    const open = { legs: [entry, stop], fills: [fill(entry, 'BUY', 20, 100, day(2))], closedAt: null };
    expect(detail(open).exit).toBe('open');
    expect(detail({ ...open, runDone: true }).exit).toBe('runEnded');
    // No stop known: no R, never one guessed.
    expect(detail({ ...open, stop: null }).risk).toBeNull();
  });

  it('measures a short trade’s excursions upside down, and has no plan without its entry’s decision', () => {
    const entry = leg('b1', 'entry', 'LMT', 100, 20, day(1), { side: 'SHORT' });
    const result = detail({ legs: [entry], fills: [fill(entry, 'SELL', 20, 100, day(2))], closedAt: null, side: 'SHORT', bars: [bar(day(2), 96, 102), bar(day(3), 92, 101)] });
    expect(result.excursion).toEqual({ bars: 2, adverse: 2, favourable: 8 });
    expect(result.plan).toBeNull();
  });
});
