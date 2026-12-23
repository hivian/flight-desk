import { describe, expect, it } from 'vitest';
import { openDatabase } from '../db/database.ts';
import { createJournalReader, type AccountSnapshot } from './journal-reader.ts';

describe('an account read from its journal, no session open', () => {
  it('values it from the last snapshot, else from the last statement’s day, else says nothing', () => {
    const db = openDatabase(':memory:');
    let snapshot: AccountSnapshot | undefined;
    const reader = createJournalReader(db, () => snapshot);
    expect([reader.lastValue(), reader.positions()]).toEqual([null, { confirmed: false, snapshotAt: null, list: [] }]);

    const insert = db.prepare('INSERT INTO account_day (day, nav, flows, other) VALUES (?, ?, 0, 0)');
    insert.run('2026-12-16', 10_000);
    insert.run('2026-12-17', 10_250);
    expect(reader.lastValue()).toEqual({ at: '2026-12-17', nav: 10_250 });

    // A short held before the recorded history: IBKR's list tells it, with nothing the fills do not know.
    snapshot = { takenAt: 1_000, nav: 10_400, positions: [{ symbol: 'TTE', currency: 'EUR', qty: -5, avgCost: 60 }] };
    expect(reader.lastValue()).toEqual({ at: 1_000, nav: 10_400 });
    expect(reader.positions()).toEqual({ confirmed: true, snapshotAt: 1_000, list: [{ symbol: 'TTE', currency: 'EUR', side: 'SHORT', qty: 5, avgCost: 60, openedAt: null, stop: null, target: null }] });
    reader.close();
  });
});
