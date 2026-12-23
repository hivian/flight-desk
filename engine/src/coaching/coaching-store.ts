import { z } from 'zod';
import type { CoachingKind, CoachingNote, JournalRead, ReviewVerdict, TradeReview } from '../../../shared/schemas.ts';
import type { Db } from '../db/database.ts';
import { deskSetting } from '../db/desk-setting.ts';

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
  const selectOfKind = db.prepare<[CoachingKind, number], CoachingNote>(
    'SELECT id, kind, body, written_at AS writtenAt, symbol FROM coaching_note WHERE kind = ? ORDER BY written_at DESC, id DESC LIMIT ?',
  );
  const countAfter = db.prepare<[number], { n: number }>('SELECT count(*) AS n FROM coaching_note WHERE id > ?');
  const newestId = db.prepare<[], { id: number }>('SELECT coalesce(max(id), 0) AS id FROM coaching_note');
  // The newest note the trader has seen, in this account's journal as its notes are.
  const seen = deskSetting(db, 'journal_seen', z.number().int().nonnegative());
  const read = (): JournalRead => {
    const id = seen.read() ?? 0;
    return { seen: id, unread: countAfter.get(id)!.n };
  };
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
    ofKind: (kind: CoachingKind, limit: number): CoachingNote[] => selectOfKind.all(kind, limit),
    read,
    // Read up to the note `id`: never back, as a page left open on an older list would take it, nor past the newest note.
    see(id: number): JournalRead {
      const upTo = Math.min(id, newestId.get()!.id);
      if (upTo > (seen.read() ?? 0)) seen.write(upTo);
      return read();
    },
  };
}
