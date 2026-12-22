import { describe, expect, it } from 'vitest';
import { moveOf, outcomeOf, planHitOf, recordOf, RECORD_MIN_CALLS } from './analysis-record.ts';
import type { AnalysisOutcome, Bar, Period } from './schemas.ts';

const DAY = 86_400_000;
const bar = (i: number, close: number, high = close, low = close): Bar => ({ time: i * DAY, open: close, high, low, close, volume: 1 });
const bars = Array.from({ length: 30 }, (_, i) => bar(i, 100 + i));
const call = (bias: 'haussier' | 'baissier' | 'neutre', outcome: Partial<AnalysisOutcome>, period: Period = '1D') => ({
  bias,
  period,
  outcome: { closeAt: 100, close5: null, close20: null, planHit: null, ...outcome },
});

describe('the analysis record', () => {
  it('takes the closes of the analysis day, five and twenty sessions later', () => {
    expect(outcomeOf(bars, 3 * DAY + 1000, null)).toEqual({ closeAt: 103, close5: 108, close20: 123, planHit: null });
    expect(outcomeOf(bars, 27 * DAY, null)).toEqual({ closeAt: 127, close5: null, close20: null, planHit: null });
    expect(outcomeOf(bars, -1, null).closeAt).toBeNull();
  });

  it('signs the move the bias’ way, none for a neutral bias nor an intraday chart', () => {
    expect(moveOf(call('haussier', { close5: 104 }), 5)).toBeCloseTo(4);
    expect(moveOf(call('baissier', { close5: 104 }), 5)).toBeCloseTo(-4);
    expect(moveOf(call('neutre', { close5: 104 }), 5)).toBeNull();
    expect(moveOf(call('haussier', { close5: 104 }, '15m'), 5)).toBeNull();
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
    expect(outcomeOf(days, 0, { entry: 100, ...long, invalidation: '' }).planHit).toBe('neither');
  });

  it('counts the calls with their sample, and gives no rate nor average under the threshold', () => {
    const right = call('haussier', { close5: 104, planHit: 'target' });
    const wrong = call('haussier', { close5: 98, planHit: 'stop' });
    const few = recordOf([right, wrong]);
    expect(few.minCalls).toBe(RECORD_MIN_CALLS);
    expect(few.horizons[0]).toEqual({ sessions: 5, calls: 2, right: null, averageMovePct: null });
    expect(few.plans).toEqual({ calls: 2, hits: null });
    const many = recordOf([right, right, right, wrong, wrong, call('neutre', { close5: 110 }), call('haussier', { close5: 110 }, '1h')]);
    expect(many.horizons[0]!.calls).toBe(5);
    expect(many.horizons[0]!.right).toBe(3);
    expect(many.horizons[0]!.averageMovePct).toBeCloseTo((3 * 4 - 2 * 2) / 5);
    expect(many.horizons[1]).toEqual({ sessions: 20, calls: 0, right: null, averageMovePct: null });
    expect(many.plans).toEqual({ calls: 5, hits: { target: 3, stop: 2, neither: 0 } });
  });
});
