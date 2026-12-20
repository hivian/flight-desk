import { describe, expect, it } from 'vitest';
import { openDatabase } from '../db/database.ts';
import { createAnalysisStore } from './analysis-store.ts';
import { scoreAnalyses } from './analysis-scoring.ts';
import { recordOf } from '../../../shared/analysis-record.ts';

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 0, 5);
const bars = (count: number, start = 100) => Array.from({ length: count }, (_, i) => ({ time: T0 + i * DAY, open: 100, high: start + i, low: start + i, close: start + i, volume: 1 }));
const answered = { answer: 'Haussier.', chosenIndicators: [], drawingIds: [], plan: null };
const request = (symbol: string, period: '1D' | '15m' = '1D') => ({ symbol, period, kind: 'standard' as const, question: '', indicators: [], visible: null, session: 'regular' as const });

describe('scoring the analyses', () => {
  it('writes the closes as the sessions come, scores no neutral bias nor intraday chart, and waits for a stock without bars', async () => {
    const db = openDatabase(':memory:');
    const analyses = createAnalysisStore(db);
    const up = analyses.create(request('AIR'), T0 + 2 * DAY + 1000);
    const flat = analyses.create(request('AIR'), T0 + 2 * DAY + 2000);
    const away = analyses.create(request('TM'), T0 + 2 * DAY);
    const intraday = analyses.create(request('AIR', '15m'), T0 + 2 * DAY + 3000);
    analyses.record(up.id, { ...answered, bias: 'haussier', plan: { entry: 102, stop: 90, target: 110, invalidation: '' } }, T0 + 2 * DAY + 5000);
    analyses.record(flat.id, { ...answered, bias: 'neutre' }, T0 + 2 * DAY + 5000);
    analyses.record(away.id, { ...answered, bias: 'baissier' }, T0 + 2 * DAY + 5000);
    analyses.record(intraday.id, { ...answered, bias: 'haussier' }, T0 + 2 * DAY + 5000);
    const daily = async (symbol: string) => (symbol === 'AIR' ? bars(10) : []);
    // The market rises 20 points a day from 1000, some 2 % a day: twice the stock's pace.
    const market = async () => bars(30, 1000).map((b) => ({ ...b, close: 1000 + 20 * (b.close - 1000) }));
    expect(await scoreAnalyses(analyses, daily, market)).toBe(1);
    expect(analyses.get(up.id)?.outcome).toEqual({ closeAt: 102, close5: 107, close20: null, benchmarkAt: 1040, benchmark5: 1140, benchmark20: null, planHit: null });
    expect(analyses.get(flat.id)?.outcome.closeAt).toBeNull();
    expect(analyses.get(intraday.id)?.outcome.closeAt).toBeNull();
    // Still waiting for its twentieth session, and for the other stock's bars.
    expect(analyses.unscored().map((a) => a.id)).toEqual([away.id, up.id]);
    expect(await scoreAnalyses(analyses, async () => bars(30), market)).toBe(2);
    // Its target, 110, touched on the eighth session.
    expect(analyses.get(up.id)?.outcome).toMatchObject({ close20: 122, benchmark20: 1440, planHit: 'target' });
    expect(analyses.unscored()).toEqual([]);
    const { horizons } = recordOf(analyses.scored());
    expect(horizons.map((h) => h.calls)).toEqual([2, 2]);
    expect(horizons.map((h) => h.right)).toEqual([null, null]);
  });

  it('reads again an analysis scored before the benchmark, and leaves the closes it had when the market gives no bars', async () => {
    const db = openDatabase(':memory:');
    const analyses = createAnalysisStore(db);
    const old = analyses.create(request('AIR'), T0 + 2 * DAY + 1000);
    analyses.record(old.id, { ...answered, bias: 'haussier' }, T0 + 2 * DAY + 5000);
    // Scored as before this change: the closes alone.
    db.prepare('UPDATE chart_analysis SET close_at = 102, close_5 = 107, close_20 = 122 WHERE id = ?').run(old.id);
    expect(analyses.scored()[0]?.outcome).toEqual({ closeAt: 102, close5: 107, close20: 122, benchmarkAt: null, benchmark5: null, benchmark20: null, planHit: null });
    expect(analyses.unscored().map((a) => a.id)).toEqual([old.id]);
    await scoreAnalyses(analyses, async () => bars(30), async () => []);
    expect(analyses.get(old.id)?.outcome).toMatchObject({ closeAt: 102, close20: 122, benchmark20: null });
    await scoreAnalyses(analyses, async () => bars(30), async () => bars(30, 1000));
    expect(analyses.get(old.id)?.outcome).toMatchObject({ benchmarkAt: 1002, benchmark5: 1007, benchmark20: 1022 });
    expect(analyses.unscored()).toEqual([]);
  });
});
