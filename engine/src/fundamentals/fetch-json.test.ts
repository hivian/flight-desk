import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchJson } from './eulerpool.ts';

const answer = (status: number, body: unknown = null) => ({ ok: status < 400, status, json: async () => body });

describe('fetchJson', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('tries once more after a server error or a cut, not after a 404', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(answer(503)).mockResolvedValueOnce(answer(200, { a: 1 }));
    vi.stubGlobal('fetch', fetch);
    expect(await fetchJson('u', 'k', 0)).toEqual({ a: 1 });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[0]![1].headers.authorization).toBe('Bearer k');

    fetch.mockReset().mockRejectedValueOnce(new Error('fetch failed')).mockResolvedValueOnce(answer(200, [1]));
    expect(await fetchJson('u', 'k', 0)).toEqual([1]);
    expect(fetch).toHaveBeenCalledTimes(2);

    fetch.mockReset().mockResolvedValue(answer(404));
    await expect(fetchJson('u', 'k', 0)).rejects.toThrow('Eulerpool a répondu 404.');
    expect(fetch).toHaveBeenCalledTimes(1);

    fetch.mockReset().mockResolvedValue(answer(503));
    await expect(fetchJson('u', 'k', 0)).rejects.toThrow('Eulerpool a répondu 503.');
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
