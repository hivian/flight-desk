import type { CoachingKind, CoachingNote, ReviewVerdict, TradeReview } from '../../../shared/schemas.ts';
import type { Db } from '../db/database.ts';

export type CoachingStore = ReturnType<typeof createCoachingStore>;

// What Hermes writes back: one verdict per trade, and its notes. Both insert-only.
export function createCoachingStore(db: Db) {
  const insertReview = db.prepare(
    'INSERT OR IGNORE INTO trade_review (trade_id, verdict, reasons, reviewed_at, broken_rules, mistakes) VALUES (?, ?, ?, ?, ?, ?)',
  );
  const selectReview = db.prepare<[string], Omit<TradeReview, 'brokenRules' | 'mistakes'> & { brokenRules: string; mistakes: string }>(
    'SELECT verdict, reasons, reviewed_at AS reviewedAt, broken_rules AS brokenRules, mistakes FROM trade_review WHERE trade_id = ?',
  );
  const insertNote = db.prepare('INSERT INTO coaching_note (kind, body, written_at, symbol) VALUES (?, ?, ?, ?)');
  const selectNotes = db.prepare<[number], CoachingNote>(
    'SELECT id, kind, body, written_at AS writtenAt, symbol FROM coaching_note ORDER BY written_at DESC, id DESC LIMIT ?',
  );
  return {
    // False when the trade already has its verdict.
    recordReview: (tradeId: string, verdict: ReviewVerdict, reasons: string, at: number, brokenRules: readonly string[] = [], mistakes: readonly string[] = []): boolean =>
      insertReview.run(tradeId, verdict, reasons, at, JSON.stringify(brokenRules), JSON.stringify(mistakes)).changes === 1,
    review(tradeId: string): TradeReview | undefined {
      const row = selectReview.get(tradeId);
      return row && { ...row, brokenRules: JSON.parse(row.brokenRules) as string[], mistakes: JSON.parse(row.mistakes) as string[] };
    },
    // `symbol`: the stock the note is about, when it is about one.
    recordNote: (kind: CoachingKind, body: string, at: number, symbol: string | null = null): number => Number(insertNote.run(kind, body, at, symbol).lastInsertRowid),
    notes: (limit: number): CoachingNote[] => selectNotes.all(limit),
    // Newest first, written from `from` up to `to`.
  };
}
