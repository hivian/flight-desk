import type { BrokerAccount } from '../../../shared/schemas.ts';
import type { Db } from '../db/database.ts';

// The day's P&L as the desk counts it: from midnight in its zone, on the account's value. IBKR's own daily P&L restarts
// each instrument on its clock (a US stock's near 6 a.m. in Paris), so it only carries the figure live between two
// values of the account, which come with IBKR's summary every 3 minutes at most: each new value sets the figure back to
// that value against the day's start. `offset` turns IBKR's daily into the desk's.
export type DayReading = { day: string; nav: number; daily: number; unrealized: number };
export type DayAnchor = DayReading & { start: number; offset: number };

// The anchor after a reading whose value and daily are both known; `kept`, the day's start already stored. A day the
// engine saw begin starts at its first value; one it started in starts where IBKR's own day did (the value less its
// daily), near midnight for stocks, which IBKR restarts while they are closed.
// ponytail: a daily that moves while the positions' unrealized P&L stays exactly the same is taken for IBKR's restart
// and absorbed; one that comes while a position trading at all hours (Bitcoin) moves the unrealized shows until the next
// value, 3 minutes at most. A real change absorbed so (a commission) is set right by that value too.
export function anchorDay(last: DayAnchor | null, reading: DayReading, kept: number | null): DayAnchor {
  const { day, nav, daily, unrealized } = reading;
  if (last?.day === day) {
    if (nav !== last.nav) return { ...reading, start: last.start, offset: nav - last.start - daily };
    if (daily !== last.daily && unrealized === last.unrealized) return { ...reading, start: last.start, offset: last.offset - (daily - last.daily) };
    return { ...last, ...reading };
  }
  const start = kept ?? (last ? nav : nav - daily);
  return { ...reading, start, offset: nav - start - daily };
}

// The desk's day P&L of an account reading, its day's start kept per day and account so a restart keeps it. Either
// figure unknown, IBKR's daily as it is: nothing is made up.
export function createDayPnl(db: Db) {
  const select = db.prepare<[string, string], { nav: number }>('SELECT nav FROM day_start WHERE day = ? AND mode = ?');
  const insert = db.prepare('INSERT OR IGNORE INTO day_start (day, mode, nav) VALUES (?, ?, ?)');
  let last: DayAnchor | null = null;
  return ({ mode, nav, dayPnl: daily, balances }: BrokerAccount, day: string): number => {
    if (!Number.isFinite(nav) || !Number.isFinite(daily)) return daily;
    const fresh = last?.day !== day;
    const kept = fresh ? (select.get(day, mode)?.nav ?? null) : null;
    last = anchorDay(last, { day, nav, daily, unrealized: balances?.unrealizedPnl ?? Number.NaN }, kept);
    if (fresh && kept === null) insert.run(day, mode, last.start);
    return daily + last.offset;
  };
}
