import { describe, expect, it } from 'vitest';
import { MARKETS, sessionNow, type Market } from './Clocks.tsx';

const [NEW_YORK, , HONG_KONG] = MARKETS as [Market, Market, Market];
// A Monday in November 2026: New York is five hours behind UTC, Hong Kong eight ahead.
const ny = (hour: number, minute = 0) => Date.UTC(2026, 10, 16, hour + 5, minute);
const hk = (hour: number, minute = 0) => Date.UTC(2026, 10, 16, hour - 8, minute);
const state = (market: Market, at: number) => sessionNow(market, at)?.state ?? 'closed';

describe('market clocks', () => {
  it('tells the regular session from the extended hours and the close, in New York time, weekends closed', () => {
    expect(state(NEW_YORK, ny(9, 29))).toBe('extended');
    expect(state(NEW_YORK, ny(9, 30))).toBe('regular');
    expect(state(NEW_YORK, ny(15, 59))).toBe('regular');
    expect(state(NEW_YORK, ny(16))).toBe('extended');
    expect(state(NEW_YORK, ny(20))).toBe('closed');
    // Sunday 15 November 2026, 11 in the morning in New York.
    expect(state(NEW_YORK, Date.UTC(2026, 10, 15, 16))).toBe('closed');
  });

  it('trades the US night over midnight, from Sunday evening to Friday morning', () => {
    expect(sessionNow(NEW_YORK, ny(3, 59))?.name).toBe('overnight');
    expect(sessionNow(NEW_YORK, ny(4))?.name).toBe('pre-market');
    expect(state(NEW_YORK, ny(20, 59))).toBe('closed');
    expect(sessionNow(NEW_YORK, ny(21))?.name).toBe('overnight');
    // Sunday 15 November, 21:00 and 20:59 in New York (02:00 and 01:59 UTC on Monday).
    expect(sessionNow(NEW_YORK, Date.UTC(2026, 10, 16, 2))?.name).toBe('overnight');
    expect(state(NEW_YORK, Date.UTC(2026, 10, 16, 1, 59))).toBe('closed');
    // Friday 20 November at 21:00, Saturday 21 at 02:00 in New York: the week is over.
    expect(state(NEW_YORK, Date.UTC(2026, 10, 21, 2))).toBe('closed');
    expect(state(NEW_YORK, Date.UTC(2026, 10, 21, 7))).toBe('closed');
  });

  it('closes Hong Kong for its lunch', () => {
    expect(sessionNow(HONG_KONG, hk(9, 10))?.name).toBe('pre-open');
    expect(state(HONG_KONG, hk(11, 59))).toBe('regular');
    expect(state(HONG_KONG, hk(12, 30))).toBe('closed');
    expect(sessionNow(HONG_KONG, hk(14))?.name).toBe('afternoon');
  });
});
