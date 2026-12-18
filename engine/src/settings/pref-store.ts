import type { Db } from '../db/database.ts';

// The desk's language, as the page keeps it (web/src/language.ts).
export const LANGUAGE_PREF = 'language';

// The page's preferences by key, as the JSON it sends: the engine keeps them without reading them, so a browser opened
// anywhere finds the same chart settings, templates and screens.
export function createPrefStore(db: Db) {
  const read = db.prepare<[string], { value: string }>('SELECT value FROM desk_pref WHERE key = ?');
  const stampOf = db.prepare<[string], { updated_at: number }>('SELECT updated_at FROM desk_pref WHERE key = ?');
  const write = db.prepare('INSERT INTO desk_pref (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at');
  return {
    // undefined while nothing was kept under the key.
    get(key: string): unknown {
      const row = read.get(key);
      return row === undefined ? undefined : (JSON.parse(row.value) as unknown);
    },
    set: (key: string, value: unknown, at: number) => void write.run(key, JSON.stringify(value), at),
    // When the key was last written; undefined while nothing was kept under it.
    stamp: (key: string): number | undefined => stampOf.get(key)?.updated_at,
  };
}
export type PrefStore = ReturnType<typeof createPrefStore>;
