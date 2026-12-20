import { afterEach, describe, expect, it, vi } from 'vitest';
import { addDays, deskDay, deskMonday, deskTime, zonedParts } from './time.ts';

describe('Paris time', () => {
  it('finds the instant of a Paris wall clock, across the changes of hour', () => {
    expect(deskTime('2026-01-15', 9)).toBe(Date.UTC(2026, 0, 15, 8));
    expect(deskTime('2026-07-15', 9)).toBe(Date.UTC(2026, 6, 15, 7));
    // The night of 29 March: 03:00 comes right after 01:59, an hour after midnight's offset.
    expect(deskTime('2026-03-29')).toBe(Date.UTC(2026, 2, 28, 23));
    expect(deskTime('2026-03-29', 12)).toBe(Date.UTC(2026, 2, 29, 10));
    expect(deskTime('2026-10-25', 12)).toBe(Date.UTC(2026, 9, 25, 11));
  });

  it('reads the day, the weekday and the Monday in Paris, not in the machine zone', () => {
    // 23:30 UTC on Sunday is already Monday in Paris.
    const late = Date.UTC(2026, 10, 8, 23, 30);
    expect(deskDay(late)).toBe('2026-11-09');
    expect(zonedParts(late).weekday).toBe(0);
    expect(deskMonday(late)).toBe('2026-11-09');
    expect(deskMonday(Date.UTC(2026, 10, 8, 12))).toBe('2026-11-02');
  });

  it('counts days on the calendar', () => {
    expect(addDays('2026-02-27', 2)).toBe('2026-03-01');
    expect(addDays('2026-01-01', -1)).toBe('2025-12-31');
  });
});

describe("the desk's zone", () => {
  // The module read again under another TZ, as the engine starting with it.
  const loaded = async (tz: string | undefined) => {
    vi.stubEnv('TZ', tz);
    vi.resetModules();
    return import('./time.ts');
  };
  afterEach(() => vi.unstubAllEnvs());

  it('is TZ: with New York, a day starts at midnight in New York', async () => {
    const time = await loaded('America/New_York');
    expect(time.deskTimeZone).toBe('America/New_York');
    expect(time.deskTime('2026-01-15')).toBe(Date.UTC(2026, 0, 15, 5));
    expect(time.deskDay(Date.UTC(2026, 0, 16, 4, 59))).toBe('2026-01-15');
    expect(time.deskDay(Date.UTC(2026, 0, 16, 5))).toBe('2026-01-16');
  });

  it("is the machine's without TZ, or with a TZ that names no zone", async () => {
    const machine = (await loaded(undefined)).deskTimeZone;
    expect(machine).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
    expect((await loaded('Not/AZone')).deskTimeZone).toBe(machine);
    expect((await loaded('')).deskTimeZone).toBe(machine);
  });

  it("is the engine's in the page, a zone the browser knows only", async () => {
    const time = await loaded('Europe/Paris');
    time.setDeskTimeZone('America/New_York');
    time.setDeskTimeZone('Not/AZone');
    expect(time.deskTimeZone).toBe('America/New_York');
  });
});
