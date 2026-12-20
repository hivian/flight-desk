import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../db/database.ts';
import { createCoachingStore } from './coaching-store.ts';

const MIGRATIONS = new URL('../db/migrations/', import.meta.url);
// The migration that gave the daily signal and the observation review their own kinds.
const NOTE_KINDS = 48;

// A desk's database as it was before that migration.
function databaseBefore(path: string) {
  const db = new Database(path);
  for (const file of readdirSync(MIGRATIONS).sort()) {
    const version = Number(/^(\d+)-/.exec(file)?.[1]);
    if (version < NOTE_KINDS) db.exec(readFileSync(new URL(file, MIGRATIONS), 'utf8'));
  }
  db.pragma(`user_version = ${NOTE_KINDS - 1}`);
  return db;
}

describe("Hermes' notes", () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it('sorts the notes already written into signals and reviews once, every row kept, and keeps them insert-only', () => {
    dir = mkdtempSync(join(tmpdir(), 'flight-desk-notes-'));
    const path = join(dir, 'desk.db');
    const before = databaseBefore(path);
    const insert = before.prepare('INSERT INTO coaching_note (id, kind, body, written_at, symbol) VALUES (?, ?, ?, ?, ?)');
    const rows: [number, string, string, number, string | null][] = [
      [1, 'weekly', 'Semaine du 7 au 11 déc. 2026 : 6 trades.', 100, null],
      [4, 'note', 'IBKR — Position : achat, une fraction d’action.', 200, null],
      [9, 'note', "Bilan de la période d'observation, du 13 novembre au 13 décembre 2026", 300, null],
      [10, 'note', 'Signal du jour, 17 décembre 2026 : CRM — un rapport battu.', 400, 'CRM'],
      [11, 'note', '**Daily signal, December 18, 2026:** nothing passes the filter today.', 500, null],
      [12, 'note', 'Observation period review, November 13 to December 13, 2026', 600, null],
      [13, 'note', 'SYM — position longue, ouverte jeudi.', 700, 'SYM'],
      [14, 'conversation', 'BTC.USD, 1W : neutre.', 800, 'BTC.USD'],
    ];
    for (const row of rows) insert.run(...row);
    before.close();

    const db = openDatabase(path);
    expect(db.prepare('SELECT id, kind, written_at AS at, symbol FROM coaching_note ORDER BY id').all()).toEqual([
      { id: 1, kind: 'weekly', at: 100, symbol: null },
      { id: 4, kind: 'note', at: 200, symbol: null },
      { id: 9, kind: 'review', at: 300, symbol: null },
      { id: 10, kind: 'signal', at: 400, symbol: 'CRM' },
      { id: 11, kind: 'signal', at: 500, symbol: null },
      { id: 12, kind: 'review', at: 600, symbol: null },
      { id: 13, kind: 'note', at: 700, symbol: 'SYM' },
      { id: 14, kind: 'conversation', at: 800, symbol: 'BTC.USD' },
    ]);
    expect(db.prepare('SELECT body FROM coaching_note WHERE id = 9').pluck().get()).toBe(rows[2]![2]);
    expect(() => db.prepare("UPDATE coaching_note SET kind = 'note' WHERE id = 10").run()).toThrow(/insert-only/);
    expect(() => db.prepare('DELETE FROM coaching_note WHERE id = 1').run()).toThrow(/insert-only/);
    db.close();
  });

  it('keeps a signal and a review as such, and refuses a kind it does not know', () => {
    const db = openDatabase(':memory:');
    const coaching = createCoachingStore(db);
    coaching.recordNote('review', 'Bilan de la période d’observation.', 1);
    coaching.recordNote('signal', 'Signal du jour : SYM.', 2, 'SYM');
    expect(coaching.notes(5).map(({ kind, symbol }) => ({ kind, symbol }))).toEqual([
      { kind: 'signal', symbol: 'SYM' },
      { kind: 'review', symbol: null },
    ]);
    expect(() => db.prepare("INSERT INTO coaching_note (kind, body, written_at) VALUES ('daily', 'x', 3)").run()).toThrow(/CHECK/);
  });

  it('counts the notes written after the newest one seen, each account on its own journal', () => {
    const paper = createCoachingStore(openDatabase(':memory:'));
    const live = createCoachingStore(openDatabase(':memory:'));
    expect(paper.read()).toEqual({ seen: 0, unread: 0 });
    const first = paper.recordNote('signal', 'Signal du jour : SYM.', 1, 'SYM');
    const second = paper.recordNote('weekly', 'Semaine propre.', 2);
    live.recordNote('note', 'AIR — position longue.', 3, 'AIR');
    expect(paper.read()).toEqual({ seen: 0, unread: 2 });
    expect(paper.see(first)).toEqual({ seen: first, unread: 1 });
    // A page left on an older list never takes it back, and none reads past the newest note.
    expect(paper.see(0)).toEqual({ seen: first, unread: 1 });
    expect(paper.see(second + 10)).toEqual({ seen: second, unread: 0 });
    paper.recordNote('conversation', 'BTC.USD : neutre.', 4, 'BTC.USD');
    expect(paper.read()).toEqual({ seen: second, unread: 1 });
    expect(live.read()).toEqual({ seen: 0, unread: 1 });
  });
});
