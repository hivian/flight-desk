import { describe, expect, it } from 'vitest';
import { openDatabase } from '../db/database.ts';
import { createAnalysisStore } from './analysis-store.ts';
import { scoreAnalyses } from './analysis-scoring.ts';
import { recordOf } from '../../../shared/analysis-record.ts';

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 0, 5);
const bars = (count: number) => Array.from({ length: count }, (_, i) => ({ time: T0 + i * DAY, open: 100, high: 100, low: 100, close: 100 + i, volume: 1 }));
const answered = { answer: 'Haussier.', chosenIndicators: [], drawingIds: [], plan: null };

describe('scoring the analyses', () => {
  it('writes the closes as the sessions come, scores no neutral bias, and waits for a stock without bars', async () => {
    const analyses = createAnalysisStore(openDatabase(':memory:'));
    const up = analyses.create({ symbol: 'AIR', period: '1D', kind: 'standard', question: '', indicators: [], visible: null }, T0 + 2 * DAY + 1000);
    const flat = analyses.create({ symbol: 'AIR', period: '1D', kind: 'standard', question: '', indicators: [], visible: null }, T0 + 2 * DAY + 2000);
    const away = analyses.create({ symbol: 'TM', period: '1D', kind: 'standard', question: '', indicators: [], visible: null }, T0 + 2 * DAY);
    analyses.record(up.id, { ...answered, bias: 'haussier' }, T0 + 2 * DAY + 5000);
    analyses.record(flat.id, { ...answered, bias: 'neutre' }, T0 + 2 * DAY + 5000);
    analyses.record(away.id, { ...answered, bias: 'baissier' }, T0 + 2 * DAY + 5000);
    const daily = async (symbol: string) => (symbol === 'AIR' ? bars(10) : []);
    expect(await scoreAnalyses(analyses, daily)).toBe(1);
    expect(analyses.get(up.id)?.outcome).toEqual({ closeAt: 102, close5: 107, close20: null });
    expect(analyses.get(flat.id)?.outcome).toEqual({ closeAt: null, close5: null, close20: null });
    // Still waiting for its twentieth session, and for the other stock's bars.
    expect(analyses.unscored().map((a) => a.id)).toEqual([away.id, up.id]);
    expect(await scoreAnalyses(analyses, async () => bars(30))).toBe(2);
    expect(analyses.get(up.id)?.outcome).toEqual({ closeAt: 102, close5: 107, close20: 122 });
    expect(analyses.unscored()).toEqual([]);
    expect(recordOf(analyses.scored()).horizons).toEqual([
      { sessions: 5, calls: 2, right: 1, averageMovePct: 0 },
      { sessions: 20, calls: 2, right: 1, averageMovePct: 0 },
    ]);
  });
});
