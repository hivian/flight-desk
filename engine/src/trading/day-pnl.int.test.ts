import { describe, expect, it } from 'vitest';
import type { BrokerAccount } from '../../../shared/schemas.ts';
import { openDatabase } from '../db/database.ts';
import { createDayPnl } from './day-pnl.ts';

const reading = (nav: number, dayPnl: number, mode: BrokerAccount['mode'] = 'paper') => ({ mode, nav, dayPnl }) as BrokerAccount;

describe('day P&L store', () => {
  it('keeps the day’s start of each account across a restart', () => {
    const db = openDatabase(':memory:');
    expect(createDayPnl(db)(reading(99_700, -300), '2026-12-18')).toBe(-300);
    // The engine restarted: IBKR's daily is now 50 lower and the value too, counted from the start kept.
    expect(createDayPnl(db)(reading(99_650, -350), '2026-12-18')).toBe(-350);
    // The live account's day starts apart.
    expect(createDayPnl(db)(reading(50_000, -20, 'live'), '2026-12-18')).toBe(-20);
    expect(db.prepare('SELECT day, mode, nav FROM day_start ORDER BY mode').all()).toEqual([
      { day: '2026-12-18', mode: 'live', nav: 50_020 },
      { day: '2026-12-18', mode: 'paper', nav: 100_000 },
    ]);
  });

  it('gives IBKR’s daily as it is while either figure is unknown, and stores nothing', () => {
    const db = openDatabase(':memory:');
    const dayPnl = createDayPnl(db);
    expect(dayPnl(reading(Number.NaN, -300), '2026-12-18')).toBe(-300);
    expect(dayPnl(reading(100_000, Number.NaN), '2026-12-18')).toBeNaN();
    expect(db.prepare('SELECT * FROM day_start').all()).toEqual([]);
  });
});
