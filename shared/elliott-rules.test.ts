import { describe, expect, it } from 'vitest';
import { checkCount } from './elliott-rules.ts';
import { positionsOf, snapTurns, swingsOf, thresholdFor } from './swings.ts';

// A count's turns a bar apart, or at the bars given.
const turns = (values: number[], at: number[] = values.map((_, i) => i)) => values.map((value, i) => ({ value, at: at[i]! }));
const fits = (tool: string, values: number[], at?: number[], running = false) => checkCount(tool, turns(values, at), running).fits;

describe('an Elliott count held to the reference', () => {
  it('tells an impulse from a diagonal, up or down, by its overlap and its lines', () => {
    expect(fits('elliottImpulse', [100, 120, 108, 150, 135, 160])).toEqual(['impulsion']);
    expect(fits('elliottImpulse', [160, 140, 152, 110, 125, 100])).toEqual(['impulsion']);
    // Wave 4 into wave 1, waves 1, 3, 5 contracting, the lines 1-3 and 2-4 converging.
    expect(fits('elliottImpulse', [100, 130, 110, 135, 125, 134])).toEqual(['diagonale contractante']);
    // Wave 4 into wave 1 again, but waves 1, 3, 5 each longer than the one before and the lines diverging.
    expect(fits('elliottImpulse', [100, 120, 110, 140, 118, 160])).toEqual(['diagonale en expansion']);
  });

  it('says which rule each pattern breaks, by price and by time, with the ratio measured', () => {
    const past = checkCount('elliottImpulse', turns([100, 120, 95, 150, 135, 160]));
    expect(past.fits).toEqual([]);
    expect(past.patterns[0]!.broken[0]).toMatch(/^2\/1 en prix à 125\s%\s: la règle demande entre 20\s% et 100\s%$/u);
    // Wave 2 ten times as long as wave 1.
    expect(checkCount('elliottImpulse', turns([100, 120, 108, 150, 135, 160], [0, 1, 11, 12, 13, 14])).patterns[0]!.broken[0]).toMatch(/^2\/1 en durée/);
    expect(checkCount('elliottImpulse', turns([100, 120, 125, 150, 135, 160])).patterns[0]!.broken).toEqual(['les vagues doivent alterner de sens, d’un sommet à un creux']);
  });

  it('spares a wave still running the minimums it can still reach, not a target ahead', () => {
    // Wave 5 a third of wave 4 so far.
    expect(fits('elliottImpulse', [100, 120, 108, 150, 135, 140])).toEqual([]);
    expect(fits('elliottImpulse', [100, 120, 108, 150, 135, 140], undefined, true)).toEqual(['impulsion']);
  });

  it('checks a correction as a zigzag and a flat, a combination as a double zigzag and a double three, and a triangle', () => {
    expect(fits('elliottCorrection', [150, 140, 145, 135])).toEqual(['zigzag']);
    expect(fits('elliottCorrection', [150, 140, 153, 135])).toEqual(['flat']);
    expect(fits('elliottCorrection', [150, 140, 165, 135])).toEqual([]);
    expect(fits('elliottCombo', [150, 130, 158, 120])).toEqual(['double trois']);
    expect(fits('elliottTriangle', [100, 120, 105, 117, 108, 114])).toEqual(['triangle contractant']);
    expect(fits('elliottTriangle', [100, 120, 105, 125, 108, 114])).toEqual([]);
  });

  it('rates the count by the guidelines, with their ratios', () => {
    const impulse = checkCount('elliottImpulse', turns([100, 120, 108, 150, 135, 160])).patterns[0]!.guidelines;
    expect(impulse[0]).toMatchObject({ met: true });
    expect(impulse[0]!.guideline).toMatch(/^2\/1 en prix entre 30\s% et 80\s%$/u);
    expect(impulse[0]!.value).toMatch(/^60\s%$/u);
    expect(impulse.find((g) => g.guideline === 'la vague 5 dépasse la fin de la vague 3')).toMatchObject({ met: true });
  });
});

describe('the swings of a stock', () => {
  const bar = (time: number, high: number, low: number, close = (high + low) / 2) => ({ time, high, low, close });
  // Up from 100 to 120, down to 105, up to 130: swings at 10 %, each at its bar's high or low.
  const bars = [bar(1, 101, 100), bar(2, 110, 104), bar(3, 120, 112), bar(4, 114, 108), bar(5, 108, 105), bar(6, 118, 107), bar(7, 130, 120), bar(8, 128, 124)];

  it('finds the turns at a threshold, alternating, at the bars’ very highs and lows, the last one running', () => {
    expect(swingsOf(bars, 10)).toEqual([
      { time: 1, price: 100, kind: 'low', confirmed: true },
      { time: 3, price: 120, kind: 'high', confirmed: true },
      { time: 5, price: 105, kind: 'low', confirmed: true },
      { time: 7, price: 130, kind: 'high', confirmed: false },
    ]);
    // A wider threshold sees one move.
    expect(swingsOf(bars, 25).map((s) => s.price)).toEqual([100, 130]);
    expect(swingsOf([], 10)).toEqual([]);
    // A bar that spans the threshold both ways (an outside bar) extends the move: no low and high on one bar.
    const outside = [bar(1, 101, 100), bar(2, 120, 110), bar(3, 125, 100), bar(4, 112, 104)];
    expect(swingsOf(outside, 10).map((swing) => [swing.time, swing.kind])).toEqual([[1, 'low'], [3, 'high'], [4, 'low']]);
  });

  it('sets a count’s turns on the bars’ highs and lows nearby, after the turn before, and leaves a target ahead', () => {
    const at = (timestamp: number, value: number) => ({ timestamp, value });
    // Drawn a bar off at 3 (119) and at 4 (106), a target at 10 past the last bar.
    expect(snapTurns([at(1, 100), at(2, 119), at(4, 106), at(6, 125), at(10, 140)], bars)).toEqual([
      at(1, 100),
      at(3, 120),
      at(5, 105),
      at(7, 130),
      at(10, 140),
    ]);
    // A top its bars would set below the bottom before it (a gap down, a count drawn on a smaller unit) stays as drawn.
    const gap = [bar(1, 101, 100), bar(2, 99, 95), bar(3, 94, 90)];
    expect(snapTurns([at(1, 100), at(2, 102), at(3, 90)], gap)).toEqual([at(1, 100), at(2, 102), at(3, 90)]);
  });

  it('places turns in bars, a target ahead by the bars’ spacing', () => {
    expect(positionsOf([{ timestamp: 3, value: 0 }, { timestamp: 10, value: 0 }], bars)).toEqual([2, 9]);
  });

  it('finds the threshold that gives at most so many turns', () => {
    expect(swingsOf(bars, thresholdFor(bars, 2))).toHaveLength(2);
    expect(swingsOf(bars, thresholdFor(bars, 4))).toHaveLength(4);
    expect(thresholdFor(bars, 100)).toBe(0.1);
  });
});
