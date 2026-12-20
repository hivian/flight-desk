import type { BrokerAccount } from '../../../shared/schemas.ts';
import type { Db } from '../db/database.ts';

// The day's P&L as the desk counts it: from midnight in its zone, on the account's value. IBKR's own daily P&L restarts
// each instrument on its clock (a US stock's near 6 a.m. in Paris), so it only carries the figure live between two
// values of the account, which come with IBKR's summary every 3 minutes at most: each new value sets the figure back to
// that value against the day's start. `offset` turns IBKR's daily into the desk's.
export type DayAnchor = { day: string; start: number; nav: number; offset: number };

// The anchor after a reading whose value and daily are both known; `kept`, the day's start already stored. A day the
// engine saw begin starts at its first value; one it started in starts where IBKR's own day did (the value less its
// daily), near midnight for stocks, which IBKR restarts while they are closed.
// ponytail: a new summary is seen by its changed value (IBKR resends only what changed); an IBKR restart while the
// value does not move at all (a weekend) shows until it moves or the desk's midnight.
export function anchorDay(last: DayAnchor | null, day: string, nav: number, daily: number, kept: number | null): DayAnchor {
  if (last?.day === day) return nav === last.nav ? last : { ...last, nav, offset: nav - last.start - daily };
  const start = kept ?? (last ? nav : nav - daily);
  return { day, start, nav, offset: nav - start - daily };
}

// The desk's day P&L of an account reading, its day's start kept per day and account so a restart keeps it. Either
// figure unknown, IBKR's daily as it is: nothing is made up.
export function createDayPnl(db: Db) {
  const select = db.prepare<[string, string], { nav: number }>('SELECT nav FROM day_start WHERE day = ? AND mode = ?');
  const insert = db.prepare('INSERT OR IGNORE INTO day_start (day, mode, nav) VALUES (?, ?, ?)');
  let last: DayAnchor | null = null;
  return ({ mode, nav, dayPnl: daily }: BrokerAccount, day: string): number => {
    if (!Number.isFinite(nav) || !Number.isFinite(daily)) return daily;
    const fresh = last?.day !== day;
    const kept = fresh ? (select.get(day, mode)?.nav ?? null) : null;
    last = anchorDay(last, day, nav, daily, kept);
    if (fresh && kept === null) insert.run(day, mode, last.start);
    return daily + last.offset;
  };
}
