import { describe, expect, it } from 'vitest';
import { messageOf } from './errors.ts';
import { z } from 'zod';
import { firstIssueMessage, firstIssueWithPath } from './schemas.ts';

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

describe('the first issue of a refused input', () => {
  it('names the field it is about, for Hermes to correct, and keeps the bare message at the top level', () => {
    const Shape = z.object({ points: z.array(z.object({ price: z.number().positive() })) });
    expect(firstIssueWithPath(Shape.safeParse({ points: [{ price: 1 }, { price: -2 }] }).error!, 'x')).toMatch(/^points\.1\.price: /);
    const bare = z.number().safeParse('a').error!;
    expect(firstIssueWithPath(bare, 'x')).toBe(bare.issues[0]!.message);
    expect(firstIssueMessage(Shape.safeParse({ points: [{ price: -2 }] }).error!, 'x')).not.toContain('points');
  });
});
