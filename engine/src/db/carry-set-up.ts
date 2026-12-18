import type { Db } from './database.ts';

// The set-up a new account's database takes from the other account's: drawings and Hermes' link (the lists are common to
// both, in their own database). Trades, decisions, verdicts, rules, the account history and the limits stay with their
// own account: limits loosened for tests on paper would not become the real money's unnoticed, the live journal starts
// from the desk's defaults.
const CARRIED = ['chart_drawing'] as const;
const CARRIED_SETTINGS = ['hermes'] as const;

export function carrySetUp(db: Db, fromPath: string): void {
  db.prepare('ATTACH DATABASE ? AS source').run(fromPath);
  try {
    db.transaction(() => {
      for (const table of CARRIED) db.exec(`INSERT INTO main.${table} SELECT * FROM source.${table}`);
      const settings = db.prepare('INSERT INTO main.desk_setting SELECT * FROM source.desk_setting WHERE key = ?');
      for (const key of CARRIED_SETTINGS) settings.run(key);
    })();
  } finally {
    db.exec('DETACH DATABASE source');
  }
}
