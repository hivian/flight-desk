import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DAY_MS } from '../../../shared/time.ts';
import { BUDGET_SPENT, createIsinCache, MONTHLY_CAP, NO_KEY } from './isin-cache.ts';

const ISIN = 'NL0000235190';
const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));
const cacheWith = (fetch: (key: string, isin: string) => Promise<string>, at: { now: number }, cost = 1) => {
  const dir = mkdtempSync(join(tmpdir(), 'isin-cache-'));
  dirs.push(dir);
  return { dir, cache: createIsinCache<string>(dir, 'k', { suffix: '.test', fetch, cost, now: () => at.now }) };
};

describe('ISIN cache', () => {
  it('peeks at the copy kept at once, asking Eulerpool in the background once it is old, and renews on demand', async () => {
    const at = { now: Date.UTC(2026, 10, 13) };
    let version = 1;
    const fetch = vi.fn(async () => `v${version}`);
    const { cache } = cacheWith(fetch, at);
    expect(cache.peek(ISIN)).toBeNull();
    // The background fetch the first peek started.
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(cache.peek(ISIN)).toEqual({ data: 'v1', fetchedAt: at.now }));
    expect(fetch).toHaveBeenCalledTimes(1);

    version = 2;
    expect(await cache.renew(ISIN)).toBe('v2');
    at.now += 8 * DAY_MS;
    expect(cache.peek(ISIN)?.data).toBe('v2');
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
  });

  it('serves the copy kept once the budget is spent, and refuses a stock it never fetched', async () => {
    const at = { now: Date.UTC(2026, 10, 13) };
    const { cache } = cacheWith(async (_key, isin) => isin, at, MONTHLY_CAP / 2);
    await cache.get(ISIN);
    at.now += 8 * DAY_MS;
    await cache.get('US0378331005');
    // Spent: the old copy serves, a new stock is refused.
    expect(await cache.get(ISIN)).toBe(ISIN);
    await expect(cache.get('FR0000120271')).rejects.toThrow(BUDGET_SPENT);
  });

  it('reads a damaged file as no copy, and asks again', async () => {
    const at = { now: Date.UTC(2026, 10, 13) };
    const fetch = vi.fn(async () => 'fresh');
    const { cache, dir } = cacheWith(fetch, at);
    await cache.get(ISIN);
    for (const file of readdirSync(dir)) writeFileSync(join(dir, file), '{damaged');
    expect(await cache.get(ISIN)).toBe('fresh');
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('needs a key, and never asks without one', async () => {
    const fetch = vi.fn(async () => 'x');
    const dir = mkdtempSync(join(tmpdir(), 'isin-cache-'));
    dirs.push(dir);
    const cache = createIsinCache<string>(dir, null, { suffix: '', fetch, cost: 1 });
    expect(cache.configured).toBe(false);
    expect(cache.peek(ISIN)).toBeNull();
    await expect(cache.get(ISIN)).rejects.toThrow(NO_KEY);
    expect(fetch).not.toHaveBeenCalled();
  });
});
