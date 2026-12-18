import { describe, expect, it } from 'vitest';
import { addDays, isDay, parisDay, parisMonday, parisTime, zonedParts } from './time.ts';

describe('Paris time', () => {
  it('finds the instant of a Paris wall clock, across the changes of hour', () => {
    expect(parisTime('2026-01-15', 9)).toBe(Date.UTC(2026, 0, 15, 8));
    expect(parisTime('2026-07-15', 9)).toBe(Date.UTC(2026, 6, 15, 7));
    // The night of 29 March: 03:00 comes right after 01:59, an hour after midnight's offset.
    expect(parisTime('2026-03-29')).toBe(Date.UTC(2026, 2, 28, 23));
    expect(parisTime('2026-03-29', 12)).toBe(Date.UTC(2026, 2, 29, 10));
    expect(parisTime('2026-10-25', 12)).toBe(Date.UTC(2026, 9, 25, 11));
  });

  it('reads the day, the weekday and the Monday in Paris, not in the machine zone', () => {
    // 23:30 UTC on Sunday is already Monday in Paris.
    const late = Date.UTC(2026, 10, 8, 23, 30);
    expect(parisDay(late)).toBe('2026-11-09');
    expect(zonedParts(late).weekday).toBe(0);
    expect(parisMonday(late)).toBe('2026-11-09');
    expect(parisMonday(Date.UTC(2026, 10, 8, 12))).toBe('2026-11-02');
  });

  it('counts days on the calendar and refuses the days that are none', () => {
    expect(addDays('2026-02-27', 2)).toBe('2026-03-01');
    expect(addDays('2026-01-01', -1)).toBe('2025-12-31');
    expect([isDay('2026-02-28'), isDay('2026-02-29'), isDay('2026-13-01'), isDay('2026-1-01'), isDay(3)]).toEqual([true, false, false, false, false]);
  });
});
