import { describe, expect, it } from 'vitest';
import { DEFAULT_FIB, extensionPrice, fibSpan, FibSettings, retracementPrice } from './fib.ts';

describe('Fibonacci levels', () => {
  it('puts a retracement 0 at B and 1 back at A, the golden ratio in between', () => {
    expect(retracementPrice(100, 200, 0)).toBe(200);
    expect(retracementPrice(100, 200, 1)).toBe(100);
    expect(retracementPrice(100, 200, 0.618)).toBeCloseTo(138.2);
    // On a logarithmic scale the levels split the move in ratio: halfway from 10 to 40 is 20; the extension multiplies.
    expect(retracementPrice(10, 40, 0.5, true)).toBeCloseTo(20);
    expect(retracementPrice(10, 40, 0.5)).toBe(25);
    expect(extensionPrice(10, 20, 15, 1, true)).toBeCloseTo(30);
    // No logarithm of a price at or under zero: the levels stay in price.
    expect(retracementPrice(-10, 40, 0.5, true)).toBe(15);
    // Drawn down, from a high to a low, it measures the bounce.
    expect(retracementPrice(200, 100, 0.382)).toBeCloseTo(138.2);
  });

  it('projects a trend-based extension from C by the move from A to B', () => {
    expect(extensionPrice(100, 150, 120, 0)).toBe(120);
    expect(extensionPrice(100, 150, 120, 1)).toBe(170);
    expect(extensionPrice(100, 150, 120, 1.618)).toBeCloseTo(200.9);
  });

  it('keeps the levels between the points unless prolonged', () => {
    expect(fibSpan(300, 100, 1000, 'none')).toEqual({ left: 100, right: 300 });
    expect(fibSpan(300, 100, 1000, 'right')).toEqual({ left: 100, right: 1000 });
    expect(fibSpan(300, 100, 1000, 'both')).toEqual({ left: 0, right: 1000 });
  });

  it('ships defaults its own schema accepts', () => {
    expect(FibSettings.parse(DEFAULT_FIB)).toEqual(DEFAULT_FIB);
  });
});
