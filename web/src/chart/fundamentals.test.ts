// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fundamentalsFailure, fundamentalsOf } from './fundamentals.ts';

const answer = (status: number, body: unknown) => ({ ok: status < 400, status, url: '/api/fundamentals', json: async () => body });
const data = { currency: 'USD', quarters: [] };

describe('fundamentalsOf', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('keeps why a stock’s fundamentals are missing, asks again a minute later, and forgets the reason once they come', async () => {
    vi.useFakeTimers();
    const fetch = vi.fn().mockResolvedValueOnce(answer(502, { error: 'Eulerpool a répondu 503.' })).mockResolvedValue(answer(200, data));
    vi.stubGlobal('fetch', fetch);
    expect(await fundamentalsOf('ALAB')).toBeNull();
    expect(fundamentalsFailure('ALAB')).toBe('Eulerpool a répondu 503.');
    // Within the minute, the failure is not asked again.
    expect(await fundamentalsOf('ALAB')).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(60_000);
    expect(await fundamentalsOf('ALAB')).toEqual(data);
    expect(fundamentalsFailure('ALAB')).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
