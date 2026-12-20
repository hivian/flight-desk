import { describe, expect, it } from 'vitest';
import { anchorDay, type DayAnchor } from './day-pnl.ts';

// The desk's day P&L of a reading: IBKR's daily moved by the anchor's offset.
const pnl = (anchor: DayAnchor) => anchor.daily + anchor.offset;
const read = (last: DayAnchor | null, day: string, nav: number, daily: number, unrealized = 2_000, kept: number | null = null) => anchorDay(last, { day, nav, daily, unrealized }, kept);

describe('day P&L from the desk’s midnight', () => {
  it('starts a day the engine saw begin at its first value, whatever IBKR’s daily still holds', () => {
    // 23:50 in Paris: a US stock lost 500 in IBKR's day, which keeps it until near 6 a.m.
    const evening = read(null, '2026-12-17', 99_500, -500);
    expect(pnl(evening)).toBe(-500);
    const midnight = read(evening, '2026-12-18', 99_500, -500);
    expect(midnight.start).toBe(99_500);
    expect(pnl(midnight)).toBe(0);
    // IBKR's daily moves live between two summaries, the positions' unrealized with it, and the desk's figure follows.
    expect(pnl(read(midnight, '2026-12-18', 99_500, -620, 1_880))).toBe(-120);
  });

  it('starts a day the engine started in where IBKR’s own day did, then keeps the start it stored', () => {
    const started = read(null, '2026-12-18', 99_700, -300);
    expect(started.start).toBe(100_000);
    expect(pnl(started)).toBe(-300);
    // After a restart the same day, the start stored is the one counted from.
    expect(pnl(read(null, '2026-12-18', 99_400, -350, 2_000, 100_000))).toBe(-600);
  });

  it('takes a daily that moves while the unrealized stays the same for IBKR’s restart: the figure does not move', () => {
    const day = read(null, '2026-12-18', 100_000, -200, 2_000, 100_200);
    expect(pnl(day)).toBe(-200);
    // 05:55 in Paris: IBKR restarts a US stock's day, its daily jumps; the positions and the value have not moved.
    expect(pnl(read(day, '2026-12-18', 100_000, 0))).toBe(-200);
  });

  it('shows no loss on a Saturday after a winning Friday on US stocks', () => {
    const friday = read(null, '2026-12-18', 100_800, 800, 2_800, 100_000);
    expect(pnl(friday)).toBe(800);
    const saturday = read(friday, '2026-12-19', 100_800, 800, 2_800);
    expect(pnl(saturday)).toBe(0);
    // IBKR restarts the stock's day in the night, the market closed: no move, all day.
    const reset = read(saturday, '2026-12-19', 100_800, 0, 2_800);
    expect(pnl(reset)).toBe(0);
    expect(pnl(read(reset, '2026-12-19', 100_800, 0, 2_800))).toBe(0);
  });

  it('lets a move of the unrealized through, and an unknown unrealized too', () => {
    const day = read(null, '2026-12-18', 100_000, 0, 2_000, 100_000);
    expect(pnl(read(day, '2026-12-18', 100_000, -150, 1_850))).toBe(-150);
    expect(pnl(read(read(day, '2026-12-18', 100_000, 0, Number.NaN), '2026-12-18', 100_000, -150, Number.NaN))).toBe(-150);
  });

  it('sets the figure back to the value against the day’s start at the next summary, a change absorbed by mistake with it', () => {
    const day = read(null, '2026-12-18', 100_000, 0, 2_000, 100_000);
    // A commission on a new position moves the daily, not the unrealized: taken for a restart.
    const absorbed = read(day, '2026-12-18', 100_000, -2);
    expect(pnl(absorbed)).toBe(0);
    // The next summary brings the value: the figure is the value against the day's start, the live moves go on from there.
    const summary = read(absorbed, '2026-12-18', 99_948, -40, 1_950);
    expect(pnl(summary)).toBe(-52);
    expect(pnl(read(summary, '2026-12-18', 99_948, -70, 1_920))).toBe(-82);
  });
});
