import { outcomeOf } from '../../../shared/analysis-record.ts';
import type { Bar } from '../../../shared/schemas.ts';
import type { AnalysisStore } from './analysis-store.ts';

// Scores the analyses with a bias against the daily closes and the market's, once an hour: the ones still missing a
// close are read again until the sessions have come. A stock the desk no longer follows gives no bars and waits.
export async function scoreAnalyses(analyses: AnalysisStore, dailyBars: (symbol: string) => Promise<Bar[]>, benchmarkBars: () => Promise<Bar[]>): Promise<number> {
  const pending = analyses.unscored();
  if (pending.length === 0) return 0;
  const benchmark = await benchmarkBars().catch((): Bar[] => []);
  const bars = new Map<string, Bar[]>();
  let scored = 0;
  for (const analysis of pending) {
    let daily = bars.get(analysis.symbol);
    if (!daily) bars.set(analysis.symbol, (daily = await dailyBars(analysis.symbol).catch(() => [])));
    const outcome = outcomeOf(daily, benchmark, analysis.requestedAt, analysis.plan);
    if (outcome.closeAt === null) continue;
    analyses.score(analysis.id, outcome);
    scored++;
  }
  return scored;
}
