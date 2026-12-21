import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createUsIsins } from './us-isins.ts';

// Eulerpool's search as the tests answer it: never the real one, whose calls the trader's plan counts.
const answering = (status: number, results: unknown) => vi.fn(async (_url: string) => Response.json({ count: 1, results }, { status }));
let dir = '';
const file = () => join(dir, 'fundamentals', 'us-isins.json');
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('the Simulation’s US ISINs', () => {
  it('takes the lab universe’s first, without asking', async () => {
    dir = mkdtempSync(join(tmpdir(), 'us-isins-'));
    const fetcher = answering(200, []);
    const isins = createUsIsins({ file: file(), key: () => 'k', fetcher: fetcher as unknown as typeof fetch, log: vi.fn() });
    expect(isins.known('AAPL')).toBe('US0378331005');
    expect(await isins.resolve('AAPL')).toBe('US0378331005');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('searches a stock once ever, on its exact ticker with a US ISIN, and keeps a miss as well as a find', async () => {
    dir = mkdtempSync(join(tmpdir(), 'us-isins-'));
    // The first hit another listing's, then the stock's own.
    const fetcher = vi.fn(async (url: string, _init?: RequestInit) =>
      url.includes('q=PLTR')
        ? Response.json({ results: [{ ticker: 'PLTR.DE', isin: 'DE000A2QA4J1' }, { ticker: 'PLTR', isin: 'US69608A1088' }] })
        : Response.json({ results: [{ ticker: 'XYZW1', isin: 'US0000000001' }] }),
    );
    const isins = createUsIsins({ file: file(), key: () => 'k', fetcher: fetcher as unknown as typeof fetch, log: vi.fn() });
    expect(isins.known('PLTR')).toBeNull();
    expect(await Promise.all([isins.resolve('PLTR'), isins.resolve('PLTR')])).toEqual(['US69608A1088', 'US69608A1088']);
    expect(await isins.resolve('XYZW')).toBeNull();
    expect(isins.known('PLTR')).toBe('US69608A1088');
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ headers: { authorization: 'Bearer k' } });
    // Kept on disk: another engine asks nothing again, the miss neither.
    expect(JSON.parse(readFileSync(file(), 'utf8'))).toEqual({ PLTR: 'US69608A1088', XYZW: null });
    const again = createUsIsins({ file: file(), key: () => 'k', fetcher: fetcher as unknown as typeof fetch, log: vi.fn() });
    expect([await again.resolve('PLTR'), await again.resolve('XYZW')]).toEqual(['US69608A1088', null]);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('asks nothing without a key, stops for the session on a plan that refuses the search, told once, and keeps no miss for a failure', async () => {
    dir = mkdtempSync(join(tmpdir(), 'us-isins-'));
    const none = answering(200, []);
    expect(await createUsIsins({ file: file(), key: () => null, fetcher: none as unknown as typeof fetch, log: vi.fn() }).resolve('PLTR')).toBeNull();
    expect(none).not.toHaveBeenCalled();

    const refusing = answering(403, null);
    const log = vi.fn();
    const isins = createUsIsins({ file: file(), key: () => 'k', fetcher: refusing as unknown as typeof fetch, log });
    expect([await isins.resolve('PLTR'), await isins.resolve('SNOW')]).toEqual([null, null]);
    expect(refusing).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledOnce();
    expect(log.mock.calls[0]![0]).toMatch(/Eulerpool refuse sa recherche \(403\)/);

    const failing = answering(503, null);
    const later = createUsIsins({ file: file(), key: () => 'k', fetcher: failing as unknown as typeof fetch, log: vi.fn() });
    expect(await later.resolve('PLTR')).toBeNull();
    expect(await later.resolve('PLTR')).toBeNull();
    expect(failing).toHaveBeenCalledTimes(2);
  });
});
