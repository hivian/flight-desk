import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createWatchlistStore } from '../watchlist/watchlists-store.ts';
import { openDatabase } from './database.ts';
import { gatherLists } from './gather-lists.ts';

describe('gatherLists', () => {
  it("gathers both accounts' lists once, a list or a stock both kept counted once", () => {
    const dir = mkdtempSync(join(tmpdir(), 'lists-'));
    const journal = (name: string, build: (store: ReturnType<typeof createWatchlistStore>) => void) => {
      const db = openDatabase(join(dir, name));
      build(createWatchlistStore(db));
      db.close();
      return join(dir, name);
    };
    const paper = journal('paper.db', (store) => {
      store.seed('Liste principale', [{ symbol: 'TTE', currency: 'EUR', primaryExchange: 'SBF' }]);
      store.add(store.create('Invest'), { symbol: 'IBIT', currency: 'USD', primaryExchange: 'NASDAQ' });
    });
    // The live journal took the paper lists once, then the trader added a stock there.
    const live = openDatabase(join(dir, 'live.db'));
    live.prepare('ATTACH DATABASE ? AS paper').run(paper);
    for (const table of ['watchlist', 'watchlist_entry']) live.exec(`INSERT INTO main.${table} SELECT * FROM paper.${table} WHERE ${table === 'watchlist' ? "name = 'Liste principale'" : "watchlist_id IN (SELECT id FROM paper.watchlist WHERE name = 'Liste principale')"}`);
    live.exec('DETACH DATABASE paper');
    const main = createWatchlistStore(live).all()[0]!;
    createWatchlistStore(live).add(main.id, { symbol: 'AIR', currency: 'EUR', primaryExchange: 'SBF' });
    live.close();

    const lists = openDatabase(join(dir, 'lists.db'));
    gatherLists(lists, [paper, join(dir, 'live.db'), join(dir, 'absent.db')]);
    const gathered = createWatchlistStore(lists).all();
    expect(gathered.map((l) => [l.name, l.symbols])).toEqual([
      ['Liste principale', ['TTE', 'AIR']],
      ['Invest', ['IBIT']],
    ]);
    // Gathered already: a second start takes nothing again, a list removed since stays removed.
    createWatchlistStore(lists).remove(gathered[1]!.id);
    gatherLists(lists, [paper]);
    expect(createWatchlistStore(lists).all().map((l) => l.name)).toEqual(['Liste principale']);
  });
});
