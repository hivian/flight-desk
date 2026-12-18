import { describe, expect, it } from 'vitest';
import { messageOf } from './errors.ts';

describe('messageOf', () => {
  it("gives an Error's message, and anything else as text", () => {
    expect(messageOf(new Error('IBKR 162'))).toBe('IBKR 162');
    expect(messageOf(new TypeError('fetch failed'))).toBe('fetch failed');
    expect(messageOf('timeout')).toBe('timeout');
    expect(messageOf(42)).toBe('42');
    expect(messageOf(undefined)).toBe('undefined');
    expect(messageOf(null)).toBe('null');
    expect(messageOf({ code: 1 })).toBe('[object Object]');
  });
});
