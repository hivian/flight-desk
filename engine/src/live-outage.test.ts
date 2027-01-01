import { describe, expect, it } from 'vitest';
import { zonedTime } from '../../shared/time.ts';
import { createOutageClock } from './live-outage.ts';

const PARIS = (h: number, m: number, s = 0) => zonedTime('Europe/Paris', 2027, 1, 5, h, m, s);

describe('the cut of the live account, timed', () => {
  it('brings the paper account five minutes after the cut, and nothing while the live one answers', () => {
    const clock = createOutageClock();
    expect(clock.look(PARIS(14, 0), true)).toBeNull();
    expect(clock.look(PARIS(14, 27), false)).toBe(PARIS(14, 32));
    expect(clock.look(PARIS(14, 30), false)).toBe(PARIS(14, 32));
  });

  it('counts on through a link that comes and goes, and anew after a minute of it', () => {
    const clock = createOutageClock();
    clock.look(PARIS(14, 0), false);
    expect(clock.look(PARIS(14, 1), true)).toBeNull();
    clock.look(PARIS(14, 1, 55), true);
    expect(clock.look(PARIS(14, 1, 58), false)).toBe(PARIS(14, 5));
    clock.look(PARIS(14, 2), true);
    clock.look(PARIS(14, 3), true);
    expect(clock.look(PARIS(14, 4), false)).toBe(PARIS(14, 9));
  });

  it('leaves IBKR’s daily reset alone, and waits five minutes past its end', () => {
    // Cut before it, in time; due during it; cut during it, to its last minute; cut once it is over.
    for (const [cut, due] of [
      [PARIS(6, 10), PARIS(6, 15)],
      [PARIS(6, 22), PARIS(7, 50)],
      [PARIS(6, 26), PARIS(7, 50)],
      [PARIS(7, 44, 30), PARIS(7, 50)],
      [PARIS(7, 45), PARIS(7, 50)],
      [PARIS(9, 0), PARIS(9, 5)],
    ] as const) {
      expect(createOutageClock().look(cut, false)).toBe(due);
    }
  });

  it('waits five minutes more after an attempt that failed', () => {
    const clock = createOutageClock();
    clock.look(PARIS(14, 0), false);
    clock.again(PARIS(14, 6));
    expect(clock.look(PARIS(14, 7), false)).toBe(PARIS(14, 11));
    clock.reset();
    expect(clock.look(PARIS(15, 0), false)).toBe(PARIS(15, 5));
  });
});
