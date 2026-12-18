import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { REQUESTS_PER_FETCH, type Statements } from './eulerpool.ts';
import { BUDGET_SPENT, createFundamentalsStore, MONTHLY_CAP, UNKNOWN_STOCK } from './fundamentals-store.ts';

const periods = ['2025-03-31', '2025-06-30', '2025-09-30', '2025-12-31', '2026-03-31'];
// Each quarter: EPS 1, free cash flow 100, EBIT 150 and amortisation 50 (EBITDA 200), net debt 1 000, 100 shares;
// the close is 50 at every quarter's end.
const statements: Statements = {
  currency: 'EUR',
  quarters: periods.map((period) => ({ period, revenue: 1000, eps: 1, ebit: 150, amortization: 50, fcf: 100, netDebt: 1000, shares: 100 })),
  closes: periods.map((period) => ({ time: Date.parse(`${period}T16:00:00Z`), close: 50 })),
};

describe('fundamentals store', () => {
  const dirs: string[] = [];
  const storeWith = (fetch: () => Promise<Statements>, at: { now: number }, key: string | null = 'k') => {
    const dir = mkdtempSync(join(tmpdir(), 'fundamentals-'));
    dirs.push(dir);
    return createFundamentalsStore(dir, key, { fetch, now: () => at.now });
  };
  afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

  it('asks once, keeps the answer a week, counts the requests', async () => {
    const at = { now: Date.UTC(2026, 10, 13) };
    const fetch = vi.fn(async () => statements);
    const store = storeWith(fetch, at);
    await Promise.all([store.get('NL0000235190'), store.get('NL0000235190')]);
    at.now += 6 * 24 * 3600 * 1000;
    expect((await store.get('NL0000235190')).quarters).toHaveLength(2);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(store.requestsThisMonth()).toBe(REQUESTS_PER_FETCH);
    at.now += 2 * 24 * 3600 * 1000;
    await store.get('NL0000235190');
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('serves the copy kept after a failure, and refuses past the monthly budget', async () => {
    const at = { now: Date.UTC(2026, 10, 13) };
    let failing = false;
    const fetch = vi.fn(async () => {
      if (failing) throw new Error('Eulerpool a répondu 500.');
      return statements;
    });
    const store = storeWith(fetch, at);
    await store.get('NL0000235190');
    at.now += 8 * 24 * 3600 * 1000;
    failing = true;
    expect((await store.get('NL0000235190')).quarters).toHaveLength(2);
    await store.get('NL0000235190');
    // Not asked again within the hour.
    expect(fetch).toHaveBeenCalledTimes(2);
    failing = false;
    // The month's budget spent (written as the store keeps it, rather than by thousands of fetches): the next one is refused.
    writeFileSync(join(dirs.at(-1)!, 'budget.json'), JSON.stringify({ month: '2026-11', requests: MONTHLY_CAP }));
    await expect(store.get('US0378331005')).rejects.toThrow(BUDGET_SPENT);
    // The month over, the count starts again.
    at.now = Date.UTC(2026, 11, 2);
    await expect(store.get('US0378331005')).resolves.toBeTruthy();
  });

  it('asks nothing again within the hour after a failure, nor for a week about a stock Eulerpool does not know', async () => {
    const at = { now: Date.UTC(2026, 10, 13) };
    let answer: 'down' | 'unknown' | 'ok' = 'down';
    const fetch = vi.fn(async () => {
      if (answer === 'down') throw new Error('Eulerpool a répondu 500.');
      if (answer === 'unknown') throw new Error('Eulerpool a répondu 404.');
      return statements;
    });
    const store = storeWith(fetch, at);
    await expect(store.get('FR0000000001')).rejects.toThrow('500');
    await expect(store.get('FR0000000001')).rejects.toThrow('500');
    expect(fetch).toHaveBeenCalledTimes(1);
    at.now += 2 * 3600 * 1000;
    answer = 'unknown';
    await expect(store.get('FR0000000001')).rejects.toThrow(UNKNOWN_STOCK);
    at.now += 3 * 24 * 3600 * 1000;
    answer = 'ok';
    await expect(store.get('FR0000000001')).rejects.toThrow(UNKNOWN_STOCK);
    expect(fetch).toHaveBeenCalledTimes(2);
    at.now += 5 * 24 * 3600 * 1000;
    expect((await store.get('FR0000000001')).quarters).toHaveLength(2);
  });

  it('needs a key', async () => {
    const store = storeWith(async () => statements, { now: 0 }, null);
    expect(store.configured).toBe(false);
    await expect(store.get('NL0000235190')).rejects.toThrow('clé Eulerpool');
  });
});
