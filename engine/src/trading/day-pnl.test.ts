import { describe, expect, it } from 'vitest';
import { anchorDay, type DayAnchor } from './day-pnl.ts';

// The desk's day P&L of a reading: IBKR's daily moved by the anchor's offset.
const pnl = (anchor: DayAnchor, daily: number) => daily + anchor.offset;

describe('day P&L from the desk’s midnight', () => {
  it('starts a day the engine saw begin at its first value, whatever IBKR’s daily still holds', () => {
    // 23:50 in Paris: a US stock lost 500 in IBKR's day, which keeps it until near 6 a.m.
    const evening = anchorDay(null, '2026-12-17', 99_500, -500, null);
    expect(pnl(evening, -500)).toBe(-500);
    const midnight = anchorDay(evening, '2026-12-18', 99_500, -500, null);
    expect(midnight.start).toBe(99_500);
    expect(pnl(midnight, -500)).toBe(0);
    // IBKR's daily moves live between two summaries, and the desk's figure with it.
    expect(pnl(anchorDay(midnight, '2026-12-18', 99_500, -620, null), -620)).toBe(-120);
  });

  it('starts a day the engine started in where IBKR’s own day did, then keeps the start it stored', () => {
    const started = anchorDay(null, '2026-12-18', 99_700, -300, null);
    expect(started.start).toBe(100_000);
    expect(pnl(started, -300)).toBe(-300);
    // After a restart the same day, the start stored is the one counted from.
    const restarted = anchorDay(null, '2026-12-18', 99_400, -350, 100_000);
    expect(pnl(restarted, -350)).toBe(-600);
  });

  it('sets the figure back to the value against the day’s start at each new summary', () => {
    const day = anchorDay(null, '2026-12-18', 100_000, 0, 100_000);
    // At 05:55 in Paris IBKR restarts a US stock's day: its daily jumps, the account's value has not moved.
    const reset = anchorDay(day, '2026-12-18', 100_000, 400, null);
    expect(pnl(reset, 400)).toBe(400);
    // The next summary brings the value: the jump is gone, the live moves go on from there.
    const summary = anchorDay(reset, '2026-12-18', 99_950, 410, null);
    expect(pnl(summary, 410)).toBe(-50);
    expect(pnl(summary, 380)).toBe(-80);
  });
});
