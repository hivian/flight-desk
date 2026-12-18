import { existsSync } from 'node:fs';
import type { Db } from './database.ts';

const LIST_TABLES = ['watchlist', 'watchlist_entry', 'watchlist_section'] as const;

// The lists are common to both accounts, in a database of their own. Each account's journal kept its own lists before:
// the first time, they are gathered there, the paper account's first, a list or a stock both had kept once.
export function gatherLists(lists: Db, journals: readonly string[]): void {
  const { n } = lists.prepare<[], { n: number }>('SELECT count(*) AS n FROM watchlist').get()!;
  if (n > 0) return;
  for (const journal of journals.filter((path) => existsSync(path))) {
    lists.prepare('ATTACH DATABASE ? AS journal').run(journal);
    try {
      lists.transaction(() => {
        for (const table of LIST_TABLES) lists.exec(`INSERT OR IGNORE INTO main.${table} SELECT * FROM journal.${table}`);
      })();
    } finally {
      lists.exec('DETACH DATABASE journal');
    }
  }
}
