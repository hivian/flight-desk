import { describe, expect, it } from 'vitest';
import { medianStart, pitchforkLines } from './pitchfork.ts';

const pivot = { x: 10, y: 100 };
const second = { x: 30, y: 40 };
const third = { x: 50, y: 120 };

describe('the pitchforks', () => {
  it('runs the median from the pivot through the middle of the two swings, the tines parallel through them', () => {
    const lines = pitchforkLines('pitchfork', [pivot, second, third], 200)!;
    // The middle of the swings is (40, 80): the median climbs 20 pixels over 30, two thirds up, to the right edge.
    const ends = [lines.median, ...lines.tines].map(([from, to]) => ({ from, x: to.x, y: to.y }));
    expect(ends.map((end) => end.from)).toEqual([pivot, second, third]);
    expect(ends.map((end) => end.x)).toEqual([200, 200, 200]);
    expect(ends[0]!.y).toBeCloseTo(100 - (190 * 2) / 3);
    expect(ends[1]!.y).toBeCloseTo(40 - (170 * 2) / 3);
    expect(ends[2]!.y).toBeCloseTo(120 - (150 * 2) / 3);
  });

  it('starts the Schiff median halfway to the second point, the modified one at the pivot’s time', () => {
    expect(medianStart('pitchfork', pivot, second)).toEqual(pivot);
    expect(medianStart('schiffPitchfork', pivot, second)).toEqual({ x: 20, y: 70 });
    expect(medianStart('modifiedSchiffPitchfork', pivot, second)).toEqual({ x: 10, y: 70 });
    const schiff = pitchforkLines('schiffPitchfork', [pivot, second, third], 200);
    expect(schiff?.median[0]).toEqual({ x: 20, y: 70 });
    // Parallel: the same slope on the median and the tines.
    const slopeOf = ([from, to]: [{ x: number; y: number }, { x: number; y: number }]) => (to.y - from.y) / (to.x - from.x);
    expect(slopeOf(schiff!.tines[0]!)).toBeCloseTo(slopeOf(schiff!.median));
  });

  it('points left when the swings lie left of the pivot, and draws nothing vertical', () => {
    const left = pitchforkLines('pitchfork', [{ x: 100, y: 50 }, { x: 60, y: 20 }, { x: 60, y: 80 }], 200);
    expect(left?.median).toEqual([{ x: 100, y: 50 }, { x: 0, y: 50 }]);
    expect(pitchforkLines('pitchfork', [{ x: 10, y: 50 }, { x: 10, y: 20 }, { x: 10, y: 80 }], 200)).toBeNull();
    expect(pitchforkLines('pitchfork', [pivot, second], 200)).toBeNull();
  });
});
