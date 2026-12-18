import { describe, expect, it } from 'vitest';
import { moveOf, outcomeOf, recordOf } from './analysis-record.ts';
import type { AnalysisOutcome } from './schemas.ts';

const DAY = 86_400_000;
const bars = Array.from({ length: 30 }, (_, i) => ({ time: i * DAY, open: 100, high: 100, low: 100, close: 100 + i, volume: 1 }));
const scored = (bias: 'haussier' | 'baissier' | 'neutre', outcome: AnalysisOutcome) => ({ bias, outcome });

describe('the analysis record', () => {
  it('takes the close of the analysis day, then five and twenty sessions later, while they exist', () => {
    expect(outcomeOf(bars, 3 * DAY + 1000)).toEqual({ closeAt: 103, close5: 108, close20: 123 });
    expect(outcomeOf(bars, 27 * DAY)).toEqual({ closeAt: 127, close5: null, close20: null });
    expect(outcomeOf(bars, -1)).toEqual({ closeAt: null, close5: null, close20: null });
  });

  it('signs the move the bias way, scores no neutral bias, and counts the record by horizon', () => {
    const up = scored('haussier', { closeAt: 100, close5: 104, close20: 97 });
    const down = scored('baissier', { closeAt: 100, close5: 104, close20: 90 });
    const flat = scored('neutre', { closeAt: 100, close5: 110, close20: 110 });
    const pending = scored('haussier', { closeAt: 100, close5: null, close20: null });
    expect(moveOf(up, 5)).toBeCloseTo(4);
    expect(moveOf(up, 20)).toBeCloseTo(-3);
    expect(moveOf(down, 5)).toBeCloseTo(-4);
    expect(moveOf(down, 20)).toBeCloseTo(10);
    expect(moveOf(flat, 5)).toBeNull();
    expect(moveOf(pending, 5)).toBeNull();
    expect(recordOf([up, down, flat, pending])).toEqual({
      horizons: [
        { sessions: 5, calls: 2, right: 1, averageMovePct: 0 },
        { sessions: 20, calls: 2, right: 1, averageMovePct: 3.5 },
      ],
    });
  });
});
