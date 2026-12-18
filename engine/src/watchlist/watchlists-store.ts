import { randomUUID } from 'node:crypto';
import { rowKey, SECTION_KEY_PREFIX, type Watchlist, type WatchlistRow } from '../../../shared/schemas.ts';
import type { WatchItem } from '../../../shared/schemas.ts';
import type { Db } from '../db/database.ts';

// The first list's name, the same word in both of the desk's languages.
export const FIRST_LIST = 'Watchlist';
// The first list on an empty desk; the lists are managed in the desk from then on.
export const FIRST_WATCHLIST: readonly WatchItem[] = [
  { symbol: 'AAPL', currency: 'USD', primaryExchange: 'NASDAQ' },
  { symbol: 'NVDA', currency: 'USD', primaryExchange: 'NASDAQ' },
  { symbol: 'MSFT', currency: 'USD', primaryExchange: 'NASDAQ' },
  { symbol: 'ASML', currency: 'EUR', primaryExchange: 'AEB' },
  { symbol: 'AIR', currency: 'EUR', primaryExchange: 'SBF' },
  { symbol: 'TTE', currency: 'EUR', primaryExchange: 'SBF' },
];

type Entry = WatchItem & { watchlistId: string; position: number };
type Section = { id: string; watchlistId: string; title: string; position: number };
type LegacyRow = WatchItem & { followed: 0 | 1 };

export type WatchlistStore = ReturnType<typeof createWatchlistStore>;

export function createWatchlistStore(db: Db) {
  const selectLists = db.prepare<[], { id: string; name: string }>('SELECT id, name FROM watchlist ORDER BY position');
  const selectList = db.prepare<[string], { id: string }>('SELECT id FROM watchlist WHERE id = ?');
  const selectEntries = db.prepare<[], Entry>(
    `SELECT watchlist_id AS watchlistId, symbol, currency, primary_exchange AS primaryExchange, position
     FROM watchlist_entry ORDER BY position`,
  );
  const selectSections = db.prepare<[], Section>(
    'SELECT id, watchlist_id AS watchlistId, title, position FROM watchlist_section ORDER BY position',
  );
  // Entries and sections share one order: a new row goes after both.
  const NEXT_POSITION = `(SELECT coalesce(max(position), -1) + 1 FROM (
       SELECT position FROM watchlist_entry WHERE watchlist_id = @watchlistId
       UNION ALL SELECT position FROM watchlist_section WHERE watchlist_id = @watchlistId))`;
  const insertList = db.prepare(
    'INSERT INTO watchlist (id, name, position) VALUES (?, ?, (SELECT coalesce(max(position), -1) + 1 FROM watchlist))',
  );
  const insertEntry = db.prepare(
    `INSERT OR IGNORE INTO watchlist_entry (watchlist_id, symbol, currency, primary_exchange, position)
     VALUES (@watchlistId, @symbol, @currency, @primaryExchange, ${NEXT_POSITION})`,
  );
  const insertSection = db.prepare(`INSERT INTO watchlist_section (id, watchlist_id, title, position) VALUES (@id, @watchlistId, @title, ${NEXT_POSITION})`);
  const renameSection = db.prepare('UPDATE watchlist_section SET title = ? WHERE id = ? AND watchlist_id = ?');
  const deleteSection = db.prepare('DELETE FROM watchlist_section WHERE id = ? AND watchlist_id = ?');
  const moveSection = db.prepare('UPDATE watchlist_section SET position = ? WHERE id = ? AND watchlist_id = ?');
  const renameList = db.prepare('UPDATE watchlist SET name = ? WHERE id = ?');
  const deleteList = db.prepare('DELETE FROM watchlist WHERE id = ?');
  const deleteEntry = db.prepare('DELETE FROM watchlist_entry WHERE watchlist_id = ? AND symbol = ?');
  const moveEntry = db.prepare('UPDATE watchlist_entry SET position = ? WHERE watchlist_id = ? AND symbol = ?');
  const selectLegacy = db.prepare<[], LegacyRow>(
    'SELECT symbol, currency, primary_exchange AS primaryExchange, followed FROM watchlist_item ORDER BY updated_at',
  );

  const all = (): Watchlist[] => {
    const entries = selectEntries.all();
    const sections = selectSections.all();
    return selectLists.all().map((list) => {
      const own = entries.filter((e) => e.watchlistId === list.id);
      const rows: (WatchlistRow & { position: number })[] = [
        ...own.map((e) => ({ kind: 'symbol' as const, symbol: e.symbol, position: e.position })),
        ...sections.filter((s) => s.watchlistId === list.id).map((s) => ({ kind: 'section' as const, id: s.id, title: s.title, position: s.position })),
      ];
      rows.sort((a, b) => a.position - b.position);
      return { ...list, symbols: own.map((e) => e.symbol), rows: rows.map(({ position: _position, ...row }) => row) };
    });
  };
  const create = (name: string) => {
    const id = randomUUID();
    insertList.run(id, name);
    return id;
  };
  const add = (watchlistId: string, item: WatchItem) => insertEntry.run({ watchlistId, ...item });

  return {
    all,
    has: (id: string) => selectList.get(id) !== undefined,
    // Every stock of every list, once: what the engine follows at the broker.
    followed(): WatchItem[] {
      const seen = new Map<string, WatchItem>();
      for (const { watchlistId: _list, ...item } of selectEntries.all()) if (!seen.has(item.symbol)) seen.set(item.symbol, item);
      return [...seen.values()];
    },
    listed: (symbol: string) => selectEntries.all().some((entry) => entry.symbol === symbol),
    create,
    rename: (id: string, name: string) => renameList.run(name, id),
    remove: (id: string) => deleteList.run(id),
    add,
    removeEntry: (id: string, symbol: string) => deleteEntry.run(id, symbol),
    // Rows named as rowKey() names them, every row of the list once; a list changed meanwhile is left as it is.
    reorder: db.transaction((id: string, keys: readonly string[]): 'done' | 'missing' | 'changed' => {
      const list = all().find((l) => l.id === id);
      if (!list) return 'missing';
      const current = list.rows.map(rowKey);
      if (keys.length !== current.length || !keys.every((key) => current.includes(key))) return 'changed';
      keys.forEach((key, position) => {
        if (key.startsWith(SECTION_KEY_PREFIX)) moveSection.run(position, key.slice(SECTION_KEY_PREFIX.length), id);
        else moveEntry.run(position, id, key);
      });
      return 'done';
    }),
    addSection(watchlistId: string, title: string) {
      const id = randomUUID();
      insertSection.run({ id, watchlistId, title });
      return id;
    },
    renameSection: (watchlistId: string, id: string, title: string) => renameSection.run(title, id, watchlistId).changes > 0,
    removeSection: (watchlistId: string, id: string) => deleteSection.run(id, watchlistId).changes > 0,
    // The first list, on a desk that has none yet: the engine's defaults with the changes made before lists existed.
    seed: db.transaction((name: string, defaults: readonly WatchItem[]) => {
      if (selectLists.all().length > 0) return;
      const legacy = selectLegacy.all();
      const changed = new Set(legacy.map((row) => row.symbol));
      const items = [
        ...defaults.filter((item) => !changed.has(item.symbol)),
        ...legacy.filter((row) => row.followed === 1).map(({ followed: _followed, ...item }) => item),
      ];
      const id = create(name);
      for (const item of items) add(id, item);
    }),
  };
}
