import { describe, expect, it } from 'vitest';
import { namesBefore, type NamedTurn } from './elliott.ts';

const turn = (id: string, degree: NamedTurn['degree'], over: Partial<NamedTurn> = {}): NamedTurn => ({ id, degree, timestamp: 1, y: 100, top: true, ...over });

describe('Elliott names at a shared turn', () => {
  it('stacks them by degree, the smallest next to the turn, each larger a line further out', () => {
    const all = [turn('a', 'minute'), turn('b', 'minor'), turn('c', 'intermediate')];
    expect(all.map((t) => namesBefore(t, all, 20))).toEqual([0, 1, 2]);
  });

  it('orders waves of one degree as drawn, and leaves alone names at another bar, on the other side or far on screen', () => {
    expect(namesBefore(turn('b', 'minor'), [turn('a', 'minor')], 20)).toBe(1);
    expect(namesBefore(turn('a', 'minor'), [turn('b', 'minor')], 20)).toBe(0);
    const apart = [turn('x', 'minute', { timestamp: 2 }), turn('y', 'minute', { top: false }), turn('z', 'minute', { y: 200 })];
    expect(namesBefore(turn('a', 'minor'), apart, 20)).toBe(0);
  });
});
