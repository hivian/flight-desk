import type { AnalysisBias, AnalysisOutcome, Bar, ChartAnalysis } from './schemas.ts';

// Hermes' record: each analysis with a bias (bullish or bearish) is scored against the daily closes five and twenty
// sessions after its day. Right when the close moved the bias' way; the move is signed the bias' way too, in percent.
export const SCORE_SESSIONS = [5, 20] as const;
export type ScoreSessions = (typeof SCORE_SESSIONS)[number];
export const SCORED_BIASES: readonly AnalysisBias[] = ['haussier', 'baissier'];

// The closes after an analysis, from the daily bars (oldest first): the close of its day (the last bar at or before its
// time), then the closes five and twenty sessions later, null while those sessions have not come.
export function outcomeOf(bars: readonly Bar[], requestedAt: number): AnalysisOutcome {
  let day = -1;
  for (let i = 0; i < bars.length && bars[i]!.time <= requestedAt; i++) day = i;
  if (day < 0) return { closeAt: null, close5: null, close20: null };
  return { closeAt: bars[day]!.close, close5: bars[day + 5]?.close ?? null, close20: bars[day + 20]?.close ?? null };
}

// The move from the analysis' close to the one `sessions` later, in percent, signed the bias' way: positive, the bias
// was right. Null while unscored.
export function moveOf(analysis: Pick<ChartAnalysis, 'bias' | 'outcome'>, sessions: ScoreSessions): number | null {
  const { bias, outcome } = analysis;
  if (!bias || !SCORED_BIASES.includes(bias) || outcome.closeAt === null || outcome.closeAt === 0) return null;
  const close = sessions === 5 ? outcome.close5 : outcome.close20;
  if (close === null) return null;
  const move = ((close - outcome.closeAt) / outcome.closeAt) * 100;
  return bias === 'haussier' ? move : -move;
}

export type RecordHorizon = { sessions: ScoreSessions; calls: number; right: number; averageMovePct: number | null };
export type AnalysisRecord = { horizons: RecordHorizon[] };

// The record over the analyses scored: how many calls at each horizon, how many right, the average move the bias' way.
export function recordOf(analyses: readonly Pick<ChartAnalysis, 'bias' | 'outcome'>[]): AnalysisRecord {
  return {
    horizons: SCORE_SESSIONS.map((sessions) => {
      const moves = analyses.map((analysis) => moveOf(analysis, sessions)).filter((move): move is number => move !== null);
      return {
        sessions,
        calls: moves.length,
        right: moves.filter((move) => move > 0).length,
        averageMovePct: moves.length === 0 ? null : moves.reduce((sum, move) => sum + move, 0) / moves.length,
      };
    }),
  };
}

// The last calls shown with the record, scored.
export const RECENT_SCORED = 20;

// Hermes' answers: a Markdown heading, and the heading the technical reading sits under, which the desk folds and the
// engine requires.
export const HEADING_LINE = /^#{1,4}\s+(.*)$/u;
export const DETAIL_HEADING = /^d[ée]tails?\b/iu;
export const hasDetailSection = (markdown: string): boolean =>
  markdown.split('\n').some((line) => {
    const heading = HEADING_LINE.exec(line.trim());
    return heading !== null && DETAIL_HEADING.test(heading[1]!);
  });
