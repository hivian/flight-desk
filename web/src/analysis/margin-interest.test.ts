import { describe, expect, it } from 'vitest';
import { marginInterest } from './margin-interest.ts';

describe('marginInterest', () => {
  it('tells what accrued since the 1st, and from a week on the month at that pace, on New York’s calendar', () => {
    // 2 Dec.: November not posted yet, in the accrual with December's first days: too early for a pace.
    expect(marginInterest(-55.47, Date.UTC(2026, 11, 2, 8, 32))).toEqual({ accrued: 55.47, perMonth: null });
    // The 15th: fourteen days accrued, carried to December's 31.
    expect(marginInterest(-17.36, Date.UTC(2026, 11, 15, 15))!.perMonth).toBeCloseTo(38.44, 2);
    // 1 Jan. 03:00 in Paris is still 31 Dec. in New York.
    expect(marginInterest(-37.2, Date.UTC(2027, 0, 1, 2))!.perMonth).toBeCloseTo(38.44, 2);
    // February's 28 days.
    expect(marginInterest(-9, Date.UTC(2027, 1, 10, 15))!.perMonth).toBeCloseTo(28, 6);
  });

  it('tells nothing when nothing is owed or IBKR has not said', () => {
    expect(marginInterest(0, Date.UTC(2026, 11, 15))).toBeNull();
    expect(marginInterest(3.5, Date.UTC(2026, 11, 15))).toBeNull();
    expect(marginInterest(Number.NaN, Date.UTC(2026, 11, 15))).toBeNull();
    expect(marginInterest(undefined, Date.UTC(2026, 11, 15))).toBeNull();
  });
});
