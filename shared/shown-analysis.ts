import { z } from 'zod';
import type { ChartAnalysis } from './schemas.ts';

// What the trader picked on each symbol, an analysis or none (null): a preference the engine keeps, the same after a
// reload, on another symbol and on the phone. `at`: the last answer known then, by the engine's clock (a phone's may be
// minutes off).
export const SHOWN_ANALYSES_PREF = 'analyses-shown';
const ShownAnalyses = z.record(z.string(), z.object({ id: z.string().nullable(), at: z.number() }));
export type ShownAnalyses = z.infer<typeof ShownAnalyses>;
export const shownAnalysesOf = (stored: unknown): ShownAnalyses => ShownAnalyses.safeParse(stored).data ?? {};

// The analysis whose drawings are on a symbol's chart, among its own; null, none. The one picked; when Hermes' drawings
// land by themselves (`draws`), the last answered that drew something, over what was picked before it. The page draws by
// it, and Hermes is told by it what the trader sees.
export function shownAnalysisOf(pick: ShownAnalyses[string] | undefined, analyses: readonly ChartAnalysis[], draws: boolean): string | null {
  const answered = analyses.filter((a) => a.status === 'done');
  const at = (analysis?: ChartAnalysis) => analysis?.answeredAt ?? 0;
  // By their answers: two asked one after the other may come back crossed.
  const landed = draws ? answered.filter((a) => a.drawingIds.length > 0).sort((a, b) => at(b) - at(a))[0] : undefined;
  // An analysis deleted since is no choice any more.
  const stands = pick && (pick.id === null || answered.some((a) => a.id === pick.id)) && at(landed) <= pick.at;
  return stands ? pick.id : (landed?.id ?? null);
}
