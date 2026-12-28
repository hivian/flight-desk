import { type AnalysisBias, type AnalysisOutcome, type AnalysisPlan, type Bar, type ChartAnalysis, type Period, type PlanHit } from './schemas.ts';
import { isIntraday } from './periods.ts';

// Hermes' record: each swing analysis with a bias (bullish or bearish) is scored against the daily closes five and
// twenty sessions after its day: right when the price went the bias' way, wrong otherwise. Its plan, when it gave one,
// is scored on which of its target or stop the daily highs and lows touched first within twenty sessions.
export const SCORE_SESSIONS = [5, 20] as const;
type ScoreSessions = (typeof SCORE_SESSIONS)[number];
const PLAN_SESSIONS = 20;
export const SCORED_BIASES: readonly AnalysisBias[] = ['haussier', 'baissier'];
// Swing calls only: an analysis on a chart under a day is no call on the closes weeks later, it is left out.
const isScored = (period: Period) => !isIntraday(period);
// Under this many calls a figure gives its count alone, no rate nor average: three calls say nothing.
export const RECORD_MIN_CALLS = 5;

const NO_OUTCOME: AnalysisOutcome = { closeAt: null, close5: null, close20: null, planHit: null };

// Which of the plan's target or stop the bars touched first; a bar touching both counts as the stop, the conservative
// reading. Neither once the sessions have all come, null before.
// ponytail: the entry is not checked, a plan whose entry never filled still counts; check it first if the record must
// read as trades.
export function planHitOf(after: readonly Bar[], plan: Pick<AnalysisPlan, 'stop' | 'target'>): PlanHit | null {
  const long = plan.target > plan.stop;
  for (const bar of after.slice(0, PLAN_SESSIONS)) {
    if (long ? bar.low <= plan.stop : bar.high >= plan.stop) return 'stop';
    if (long ? bar.high >= plan.target : bar.low <= plan.target) return 'target';
  }
  return after.length >= PLAN_SESSIONS ? 'neither' : null;
}

// What the price did after an analysis, from the stock's daily bars (oldest first): the close of its day (the last bar
// at or before its time), then the closes five and twenty sessions later, and its plan's first level touched; null
// while those sessions have not come.
export function outcomeOf(bars: readonly Bar[], requestedAt: number, plan: AnalysisPlan | null): AnalysisOutcome {
  let day = -1;
  for (let i = 0; i < bars.length && bars[i]!.time <= requestedAt; i++) day = i;
  if (day < 0) return NO_OUTCOME;
  const closeOf = (sessions: number) => bars[day + sessions]?.close ?? null;
  return {
    closeAt: closeOf(0),
    close5: closeOf(5),
    close20: closeOf(20),
    planHit: plan ? planHitOf(bars.slice(day + 1), plan) : null,
  };
}

type Scored = Pick<ChartAnalysis, 'bias' | 'period' | 'outcome'>;
const isCall = ({ bias, period }: Scored) => bias !== null && SCORED_BIASES.includes(bias) && isScored(period);
const changePct = (from: number | null, to: number | null) => (from === null || from === 0 || to === null ? null : ((to - from) / from) * 100);

// The move from the analysis' close to the one `sessions` later, in percent, signed the bias' way: positive, the bias
// was right. Null while unscored.
export function moveOf(analysis: Scored, sessions: ScoreSessions): number | null {
  const { outcome } = analysis;
  const move = isCall(analysis) ? changePct(outcome.closeAt, sessions === 5 ? outcome.close5 : outcome.close20) : null;
  return move === null ? null : analysis.bias === 'haussier' ? move : -move;
}

// A figure out of `calls`, null under the threshold.
const shown = <T>(calls: number, value: T) => (calls < RECORD_MIN_CALLS ? null : value);
const average = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;

type RecordHorizon = { sessions: ScoreSessions; calls: number; right: number | null; averageMovePct: number | null };
type PlanRecord = { calls: number; hits: Record<PlanHit, number> | null };
export type AnalysisRecord = { minCalls: number; horizons: RecordHorizon[]; plans: PlanRecord };

// The record over the calls scored: at each horizon how many, how many right, the average move the
// bias' way; the plans, how many reached their target first, their stop first, neither. Every figure with
// its count, and none under RECORD_MIN_CALLS.
export function recordOf(analyses: readonly Scored[]): AnalysisRecord {
  const calls = analyses.filter(isCall);
  const plans = calls.flatMap(({ outcome }) => (outcome.planHit ? [outcome.planHit] : []));
  const count = (hit: PlanHit) => plans.filter((found) => found === hit).length;
  return {
    minCalls: RECORD_MIN_CALLS,
    horizons: SCORE_SESSIONS.map((sessions) => {
      const moves = calls.map((call) => moveOf(call, sessions)).filter((move) => move !== null);
      const n = moves.length;
      return {
        sessions,
        calls: n,
        right: shown(n, moves.filter((move) => move > 0).length),
        averageMovePct: shown(n, average(moves)),
      };
    }),
    plans: { calls: plans.length, hits: shown(plans.length, { target: count('target'), stop: count('stop'), neither: count('neither') }) },
  };
}

// The last calls shown with the record, scored.
export const RECENT_SCORED = 20;

// Hermes' answers: a Markdown heading, and the heading the technical reading sits under, which the desk folds and the
// engine requires.
export const HEADING_LINE = /^#{1,4}\s+(.*)$/u;
export const DETAIL_HEADING = /^\**d[ée]tails?\b/iu;
const detailLine = (lines: readonly string[]) =>
  lines.findIndex((line) => {
    const heading = HEADING_LINE.exec(line.trim());
    return heading !== null && DETAIL_HEADING.test(heading[1]!);
  });
export const hasDetailSection = (markdown: string): boolean => detailLine(markdown.split('\n')) >= 0;
// A text cut at that heading: all of it above when it has none.
export function aboveDetail(markdown: string): { above: string; detail: string } {
  const lines = markdown.split('\n');
  const at = detailLine(lines);
  return at < 0 ? { above: markdown, detail: '' } : { above: lines.slice(0, at).join('\n').trim(), detail: lines.slice(at + 1).join('\n').trim() };
}
