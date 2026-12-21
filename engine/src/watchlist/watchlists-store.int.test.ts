import { describe, expect, it } from 'vitest';
import type { WatchItem } from '../../../shared/schemas.ts';
import { openDatabase } from '../db/database.ts';
import { createWatchlistStore, FIRST_LIST, FIRST_WATCHLIST } from './watchlists-store.ts';

const AIR: WatchItem = { symbol: 'AIR', currency: 'EUR', primaryExchange: 'SBF' };
const AAPL: WatchItem = { symbol: 'AAPL', currency: 'USD', primaryExchange: 'NASDAQ' };
const MC: WatchItem = { symbol: 'MC', currency: 'EUR', primaryExchange: 'SBF' };

describe('watchlist store', () => {
  it('seeds a first list once, from the defaults and the stocks added before lists existed', () => {
    const db = openDatabase(':memory:');
    db.prepare("INSERT INTO watchlist_item VALUES ('MC', 'EUR', 'SBF', 1, 1), ('AIR', 'EUR', 'SBF', 0, 2)").run();
    const store = createWatchlistStore(db);
    store.seed('Liste principale', [AIR, AAPL]);
    store.seed('Encore', [AIR]);
    expect(store.all()).toEqual([
      {
        id: expect.any(String),
        name: 'Liste principale',
        symbols: ['AAPL', 'MC'],
        rows: [
          { kind: 'symbol', symbol: 'AAPL' },
          { kind: 'symbol', symbol: 'MC' },
        ],
      },
    ]);
  });

  it("opens an empty desk on US stocks only, which the Simulation prices, and leaves a desk's own lists as they are", () => {
    const fresh = createWatchlistStore(openDatabase(':memory:'));
    fresh.seed(FIRST_LIST, FIRST_WATCHLIST);
    expect(fresh.followed().every((item) => item.currency === 'USD')).toBe(true);
    expect(fresh.followed()).toHaveLength(FIRST_WATCHLIST.length);
    // A desk opened before keeps its Paris stocks.
    const kept = createWatchlistStore(openDatabase(':memory:'));
    kept.add(kept.create('Europe'), AIR);
    kept.seed(FIRST_LIST, FIRST_WATCHLIST);
    expect(kept.all().map((list) => [list.name, list.symbols])).toEqual([['Europe', ['AIR']]]);
  });

  it('keeps each list in the trader order, follows a stock once across lists, and lets a list go with its entries', () => {
    const store = createWatchlistStore(openDatabase(':memory:'));
    const tech = store.create('Tech');
    const europe = store.create('Europe');
    store.add(tech, AAPL);
    store.add(europe, AIR);
    store.add(europe, MC);
    store.add(europe, AIR);
    store.add(tech, AIR);
    store.reorder(europe, ['MC', 'AIR']);
    expect(store.all().map((list) => [list.name, list.symbols])).toEqual([
      ['Tech', ['AAPL', 'AIR']],
      ['Europe', ['MC', 'AIR']],
    ]);
    expect(store.followed().map((item) => item.symbol).sort()).toEqual(['AAPL', 'AIR', 'MC']);

    store.remove(europe);
    expect(store.listed('MC')).toBe(false);
    expect(store.listed('AIR')).toBe(true);
  });

  it('places sections among the stocks, keeps them through a reorder, and drops one without its stocks', () => {
    const store = createWatchlistStore(openDatabase(':memory:'));
    const list = store.create('Swing');
    store.add(list, AAPL);
    const europe = store.addSection(list, 'Europe');
    store.add(list, AIR);
    store.add(list, MC);
    const rows = () => store.all()[0]!.rows.map((row) => (row.kind === 'symbol' ? row.symbol : `[${row.title}]`));
    expect(rows()).toEqual(['AAPL', '[Europe]', 'AIR', 'MC']);

    store.reorder(list, [`section:${europe}`, 'MC', 'AIR', 'AAPL']);
    expect(rows()).toEqual(['[Europe]', 'MC', 'AIR', 'AAPL']);
    expect(store.renameSection(list, europe, 'Zone euro')).toBe(true);
    expect(rows()[0]).toBe('[Zone euro]');

    expect(store.removeSection(list, europe)).toBe(true);
    expect(rows()).toEqual(['MC', 'AIR', 'AAPL']);
    expect(store.removeSection(list, europe)).toBe(false);
  });
});
