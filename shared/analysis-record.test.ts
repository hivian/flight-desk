import { describe, expect, it } from 'vitest';
import { moveOf, netMoveOf, outcomeOf, planHitOf, recordOf, RECORD_MIN_CALLS } from './analysis-record.ts';
import type { AnalysisOutcome, Bar, Period } from './schemas.ts';

const DAY = 86_400_000;
const bar = (i: number, close: number, high = close, low = close): Bar => ({ time: i * DAY, open: close, high, low, close, volume: 1 });
const bars = Array.from({ length: 30 }, (_, i) => bar(i, 100 + i));
const market = Array.from({ length: 30 }, (_, i) => bar(i, 1000 + 10 * i));
const NONE = { benchmarkAt: null, benchmark5: null, benchmark20: null, planHit: null };
const call = (bias: 'haussier' | 'baissier' | 'neutre', outcome: Partial<AnalysisOutcome>, period: Period = '1D') => ({
  bias,
  period,
  outcome: { closeAt: 100, close5: null, close20: null, ...NONE, ...outcome },
});

describe('the analysis record', () => {
  it('takes the closes of the analysis day, five and twenty sessions later, and the market’s on the same days', () => {
    expect(outcomeOf(bars, market, 3 * DAY + 1000, null)).toEqual({ closeAt: 103, close5: 108, close20: 123, benchmarkAt: 1030, benchmark5: 1080, benchmark20: 1230, planHit: null });
    expect(outcomeOf(bars, market, 27 * DAY, null)).toMatchObject({ closeAt: 127, close5: null, close20: null, benchmarkAt: 1270, benchmark5: null });
    expect(outcomeOf(bars, market, -1, null).closeAt).toBeNull();
    // The market's bars stop short of the fifth session: no close for it yet. A day it did not trade takes its last.
    expect(outcomeOf(bars, market.slice(0, 7), 0, null)).toMatchObject({ benchmarkAt: 1000, benchmark5: 1050, benchmark20: null });
    expect(outcomeOf(bars, [market[0]!, market[9]!], 0, null)).toMatchObject({ benchmarkAt: 1000, benchmark5: 1000, benchmark20: null });
  });

  it('nets the move of the market’s, the bias’ way: a bullish call must outrun it, a bearish one lag it', () => {
    // The stock +4 %, the market +6 %: right on the close, wrong on the net move.
    const up = call('haussier', { close5: 104, benchmarkAt: 1000, benchmark5: 1060 });
    expect(moveOf(up, 5)).toBeCloseTo(4);
    expect(netMoveOf(up, 5)).toBeCloseTo(-2);
    // The stock +4 % while the market rose 6 %: a bearish call that lagged it is right.
    const down = call('baissier', { close5: 104, benchmarkAt: 1000, benchmark5: 1060 });
    expect(moveOf(down, 5)).toBeCloseTo(-4);
    expect(netMoveOf(down, 5)).toBeCloseTo(2);
    expect(netMoveOf(call('neutre', { close5: 104, benchmarkAt: 1000, benchmark5: 1060 }), 5)).toBeNull();
    expect(netMoveOf(call('haussier', { close5: 104, benchmarkAt: 1000, benchmark5: 1060 }, '15m'), 5)).toBeNull();
  });

  it('finds which of the target or the stop came first, the stop on a day touching both, neither after twenty sessions', () => {
    const long = { stop: 95, target: 110 };
    const short = { stop: 105, target: 90 };
    const flat = Array.from({ length: 20 }, (_, i) => bar(i, 100, 101, 99));
    expect(planHitOf([bar(0, 100, 101, 99), bar(1, 108, 111, 100), bar(2, 94, 100, 94)], long)).toBe('target');
    expect(planHitOf([bar(0, 96, 100, 94), bar(1, 108, 111, 100)], long)).toBe('stop');
    expect(planHitOf([bar(0, 100, 112, 93)], long)).toBe('stop');
    expect(planHitOf([bar(0, 100, 101, 89)], short)).toBe('target');
    expect(planHitOf([bar(0, 100, 106, 89)], short)).toBe('stop');
    expect(planHitOf(flat.slice(0, 19), long)).toBeNull();
    expect(planHitOf(flat, long)).toBe('neither');
    // Past the twentieth session nothing counts.
    expect(planHitOf([...flat, bar(20, 120, 120, 100)], long)).toBe('neither');
    // From the bars after the analysis day: its own day's range does not count.
    const days = [bar(0, 100, 120, 80), ...flat.map((b, i) => ({ ...b, time: (i + 1) * DAY }))];
    expect(outcomeOf(days, [], 0, { entry: 100, ...long, invalidation: '' }).planHit).toBe('neither');
  });

  it('counts the calls with their sample, and gives no rate nor average under the threshold', () => {
    const right = call('haussier', { close5: 104, benchmarkAt: 1000, benchmark5: 1010, planHit: 'target' });
    const wrong = call('haussier', { close5: 104, benchmarkAt: 1000, benchmark5: 1060, planHit: 'stop' });
    const few = recordOf([right, wrong]);
    expect(few.minCalls).toBe(RECORD_MIN_CALLS);
    expect(few.horizons[0]).toEqual({ sessions: 5, calls: 2, right: null, averageNetPct: null, averageMovePct: null });
    expect(few.plans).toEqual({ calls: 2, hits: null });
    const many = recordOf([right, right, right, wrong, wrong, call('neutre', { close5: 110 }), call('haussier', { close5: 110, benchmarkAt: 1000, benchmark5: 1000 }, '1h')]);
    expect(many.horizons[0]!.calls).toBe(5);
    expect(many.horizons[0]!.right).toBe(3);
    expect(many.horizons[0]!.averageNetPct).toBeCloseTo((3 * 3 - 2 * 2) / 5);
    expect(many.horizons[0]!.averageMovePct).toBeCloseTo(4);
    expect(many.horizons[1]).toEqual({ sessions: 20, calls: 0, right: null, averageNetPct: null, averageMovePct: null });
    expect(many.plans).toEqual({ calls: 5, hits: { target: 3, stop: 2, neither: 0 } });
  });

  it('reads an analysis scored before the benchmark and the plan: its raw move stays, the record waits for its net one', () => {
    const old = call('haussier', { close5: 104, close20: 97 });
    expect(moveOf(old, 5)).toBeCloseTo(4);
    expect(netMoveOf(old, 5)).toBeNull();
    expect(recordOf([old]).horizons.map((h) => h.calls)).toEqual([0, 0]);
    expect(recordOf([old]).plans.calls).toBe(0);
  });
});
