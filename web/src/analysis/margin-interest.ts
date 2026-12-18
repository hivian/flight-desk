// IBKR counts the days of interest on New York's calendar.
const NEW_YORK_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });
// Days of accrual before the month's pace is told. IBKR's AccruedCash holds the interest accrued and not yet posted:
// until it posts the month before, about its third business day, that month is in it too (−55,47 € on 2 Dec. 2026,
// November's whole and two days of December). Past the first week it holds the month so far; a week also evens out a
// day accrued after New York's close and a weekend landing in one batch.
const DAYS_BEFORE_PACE = 7;
export const PACE_FROM_DAY = DAYS_BEFORE_PACE + 1;

export type MarginInterest = { accrued: number; perMonth: number | null };

// The margin loan's interest from IBKR's AccruedCash (accrued and not yet posted, net of any credit interest, negative
// when owed): what is accrued, and from the 8th the whole month at the pace of the days gone. Null when nothing is
// owed.
export function marginInterest(accruedCash: number | undefined, now: number): MarginInterest | null {
  if (accruedCash === undefined || !Number.isFinite(accruedCash) || accruedCash >= 0) return null;
  const [year, month, day] = NEW_YORK_DAY.format(now).split('-').map(Number) as [number, number, number];
  const elapsed = day - 1;
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return { accrued: -accruedCash, perMonth: elapsed >= DAYS_BEFORE_PACE ? (-accruedCash / elapsed) * days : null };
}
