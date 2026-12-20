import { randomUUID } from 'node:crypto';
import { SCORED_BIASES, SCORED_PERIODS } from '../../../shared/analysis-record.ts';
import type { AnalysisBias, AnalysisIndicator, AnalysisOutcome, AnalysisPlan, AnalysisRequest, ChartAnalysis, PlanHit } from '../../../shared/schemas.ts';
import type { Db } from '../db/database.ts';

// The analyses listed per stock, the newest first: enough to read back.
const KEPT_PER_STOCK = 50;
// The exchanges before a question that Hermes reads with it: the conversation's last ones.
const CONVERSATION_MAX = 10;

type Row = {
  id: string;
  symbol: string;
  period: ChartAnalysis['period'];
  kind: ChartAnalysis['kind'];
  session: ChartAnalysis['session'];
  question: string;
  indicatorsJson: string;
  visibleJson: string | null;
  status: ChartAnalysis['status'];
  answer: string | null;
  bias: AnalysisBias | null;
  chosenIndicatorsJson: string;
  drawingIdsJson: string;
  planJson: string | null;
  closeAt: number | null;
  close5: number | null;
  close20: number | null;
  benchmarkAt: number | null;
  benchmark5: number | null;
  benchmark20: number | null;
  planHit: PlanHit | null;
  requestedAt: number;
  answeredAt: number | null;
};
const COLUMNS = `id, symbol, period, kind, session, question, indicators_json AS indicatorsJson, visible_json AS visibleJson, status, answer, bias,
  chosen_indicators_json AS chosenIndicatorsJson, drawing_ids_json AS drawingIdsJson, plan_json AS planJson,
  close_at AS closeAt, close_5 AS close5, close_20 AS close20, benchmark_at AS benchmarkAt, benchmark_5 AS benchmark5,
  benchmark_20 AS benchmark20, plan_hit AS planHit, requested_at AS requestedAt, answered_at AS answeredAt`;
const analysisOf = ({ indicatorsJson, visibleJson, chosenIndicatorsJson, drawingIdsJson, planJson, closeAt, close5, close20, benchmarkAt, benchmark5, benchmark20, planHit, ...row }: Row): ChartAnalysis => ({
  ...row,
  outcome: { closeAt, close5, close20, benchmarkAt, benchmark5, benchmark20, planHit },
  indicators: JSON.parse(indicatorsJson),
  visible: visibleJson === null ? null : JSON.parse(visibleJson),
  chosenIndicators: JSON.parse(chosenIndicatorsJson),
  drawingIds: JSON.parse(drawingIdsJson),
  plan: planJson === null ? null : JSON.parse(planJson),
});

export type AnalysisStore = ReturnType<typeof createAnalysisStore>;

export function createAnalysisStore(db: Db) {
  const insert = db.prepare(
    `INSERT INTO chart_analysis (id, symbol, period, kind, session, question, indicators_json, visible_json, status, requested_at)
     VALUES (@id, @symbol, @period, @kind, @session, @question, @indicatorsJson, @visibleJson, 'pending', @requestedAt)`,
  );
  const byId = db.prepare<[string], Row>(`SELECT ${COLUMNS} FROM chart_analysis WHERE id = ?`);
  const bySymbol = db.prepare<[string, number], Row>(`SELECT ${COLUMNS} FROM chart_analysis WHERE symbol = ? ORDER BY requested_at DESC LIMIT ?`);
  const pendingOnes = db.prepare<[], Row>(`SELECT ${COLUMNS} FROM chart_analysis WHERE status = 'pending' ORDER BY requested_at`);
  const pendingBefore = db.prepare<[number], Row>(`SELECT ${COLUMNS} FROM chart_analysis WHERE status = 'pending' AND requested_at < ? ORDER BY requested_at`);
  const giveUp = db.prepare(`UPDATE chart_analysis SET status = 'failed', answer = @reason, answered_at = @failedAt WHERE id = @id AND status = 'pending'`);
  const answer = db.prepare(
    `UPDATE chart_analysis SET status = 'done', answer = @answer, bias = @bias, chosen_indicators_json = @chosenIndicatorsJson,
       drawing_ids_json = @drawingIdsJson, plan_json = @planJson, answered_at = @answeredAt
     WHERE id = @id AND status = 'pending'`,
  );
  const listed = (values: readonly string[]) => values.map((value) => `'${value}'`).join(', ');
  const calls = `status = 'done' AND bias IN (${listed(SCORED_BIASES)}) AND period IN (${listed(SCORED_PERIODS)})`;
  // An analysis scored before the benchmark was read is read again for it.
  const unscored = db.prepare<[], Row>(`SELECT ${COLUMNS} FROM chart_analysis WHERE ${calls} AND (close_5 IS NULL OR close_20 IS NULL OR benchmark_20 IS NULL) ORDER BY requested_at`);
  const scored = db.prepare<[number], Row>(`SELECT ${COLUMNS} FROM chart_analysis WHERE ${calls} AND close_at IS NOT NULL ORDER BY requested_at DESC LIMIT ?`);
  const setOutcome = db.prepare(
    `UPDATE chart_analysis SET close_at = @closeAt, close_5 = @close5, close_20 = @close20, benchmark_at = @benchmarkAt, benchmark_5 = @benchmark5,
       benchmark_20 = @benchmark20, plan_hit = @planHit WHERE id = @id`,
  );
  const deleteOne = db.prepare('DELETE FROM chart_analysis WHERE id = ?');
  const deleteSymbol = db.prepare('DELETE FROM chart_analysis WHERE symbol = ?');
  const answeredBefore = db.prepare<[string, number, number], Row>(
    `SELECT ${COLUMNS} FROM chart_analysis WHERE symbol = ? AND status = 'done' AND requested_at < ? ORDER BY requested_at DESC LIMIT ?`,
  );
  const get = (id: string) => {
    const row = byId.get(id);
    return row ? analysisOf(row) : null;
  };

  return {
    // The analyses Hermes has in hand: what it may read is bounded by them.
    pending: (): ChartAnalysis[] => pendingOnes.all().map(analysisOf),
    // Those in hand since before `before`: given up with `fail`, the reason where the answer would be; a late answer
    // is refused as any second one.
    stalePending: (before: number): ChartAnalysis[] => pendingBefore.all(before).map(analysisOf),
    fail: (id: string, reason: string, failedAt: number) => (giveUp.run({ id, reason, failedAt }).changes === 1 ? get(id) : null),
    create: (request: AnalysisRequest, requestedAt: number): ChartAnalysis => {
      const id = randomUUID();
      const { symbol, period, kind, question, session } = request;
      insert.run({
        id,
        symbol,
        period,
        kind,
        session,
        question,
        indicatorsJson: JSON.stringify(request.indicators),
        visibleJson: request.visible ? JSON.stringify(request.visible) : null,
        requestedAt,
      });
      return get(id)!;
    },
    get,
    forSymbol: (symbol: string) => bySymbol.all(symbol, KEPT_PER_STOCK).map(analysisOf),
    // Answered once: a second answer to the same request is refused (null).
    record: (id: string, answered: { answer: string; bias: AnalysisBias; chosenIndicators: AnalysisIndicator[]; drawingIds: string[]; plan: AnalysisPlan | null }, answeredAt: number) =>
      answer.run({
        id,
        answer: answered.answer,
        bias: answered.bias,
        chosenIndicatorsJson: JSON.stringify(answered.chosenIndicators),
        drawingIdsJson: JSON.stringify(answered.drawingIds),
        planJson: answered.plan ? JSON.stringify(answered.plan) : null,
        answeredAt,
      }).changes === 1
        ? get(id)
        : null,
    // The swing analyses with a bias still missing a close, the oldest first; the closes written as the sessions come.
    unscored: () => unscored.all().map(analysisOf),
    score: (id: string, outcome: AnalysisOutcome) => setOutcome.run({ id, ...outcome }).changes === 1,
    // The swing analyses scored, the newest first: Hermes' record is read from them.
    scored: (limit = Number.MAX_SAFE_INTEGER) => scored.all(limit).map(analysisOf),
    // The conversation on a stock before a question: the exchanges answered, the oldest first.
    conversation: (symbol: string, before: number) => answeredBefore.all(symbol, before, CONVERSATION_MAX).map(analysisOf).reverse(),
    // A fresh start on the stock: its exchanges deleted, the next question without them. Returns what was deleted.
    clear: (symbol: string) => {
      const removed = bySymbol.all(symbol, Number.MAX_SAFE_INTEGER).map(analysisOf);
      deleteSymbol.run(symbol);
      return removed;
    },
    remove: (id: string) => {
      const found = get(id);
      if (found) deleteOne.run(id);
      return found;
    },
  };
}
