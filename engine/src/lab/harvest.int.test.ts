import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LAB_DEFAULTS } from '../../../shared/lab.ts';
import { LAB_UNIVERSE } from '../../../shared/lab-universe.ts';
import type { Bar, Instrument, WatchItem } from '../../../shared/schemas.ts';
import { DAY_MS, parisTime } from '../../../shared/time.ts';
import { openDatabase, type Db } from '../db/database.ts';
import { createHarvester } from './harvest.ts';
import { createLabStore, type LabStore } from './lab-store.ts';

const FROM = parisTime(LAB_DEFAULTS.historyFrom);
// 600 daily bars, the first 100 before the history starts.
const ALL: Bar[] = Array.from({ length: 600 }, (_, i) => ({ time: FROM + (i - 100) * DAY_MS, open: 100, high: 101, low: 99, close: 100 + i, volume: i }));
const PAGE = 200;

let db: Db;
let store: LabStore;

beforeEach(() => {
  db = openDatabase(':memory:');
  store = createLabStore(db);
});
afterEach(() => db.close());

// A broker that knows MSFT and AAPL only, pages its history backwards 200 bars at a time, and refuses the rest.
function scriptedGateway() {
  const followed = new Set<string>(['AAPL']);
  const unfollowed: string[] = [];
  const requests: (number | undefined)[] = [];
  const instrument = (symbol: string): Instrument => ({ symbol, name: symbol, currency: 'USD', exchange: 'X', isin: null, minTick: 0.02, tickBands: [], quotes: 'delayed' });
  return {
    unfollowed,
    requests,
    instruments: () => [...followed].map(instrument),
    follow: async (item: WatchItem) => {
      if (item.symbol !== 'MSFT') throw new Error(`Contrat introuvable : ${item.symbol}`);
      followed.add(item.symbol);
      return instrument(item.symbol);
    },
    unfollow: (symbol: string) => void unfollowed.push(symbol),
    bars: async (symbol: string, _period: '1D', to?: number) => {
      requests.push(to);
      if (!followed.has(symbol)) throw new Error('Pas suivi');
      const before = to === undefined ? ALL : ALL.filter((bar) => bar.time < to);
      return before.slice(-PAGE);
    },
  };
}

describe('the harvest', () => {
  it('pages each stock back to the start of the history, keeps the bars from there, and marks what failed', async () => {
    const gateway = scriptedGateway();
    const wait = vi.fn(async () => undefined);
    const harvester = createHarvester({ store, gateway, now: () => 1, log: () => undefined, wait });
    expect(harvester.status()).toMatchObject({ running: false, done: 0, total: LAB_UNIVERSE.length });
    harvester.start();
    expect(harvester.status().running).toBe(true);
    await vi.waitFor(() => expect(harvester.status().running).toBe(false));
    const msft = store.symbols.get('MSFT')!;
    expect(msft).toMatchObject({ currency: 'USD', minTick: 0.02, bars: 500, from: FROM, to: ALL.at(-1)!.time, failed: null });
    expect(msft.harvestedAt).toBe(1);
    expect(store.symbols.get('AAPL')).toMatchObject({ bars: 500, failed: null });
    // Three pages each: 600 bars, 200 a page, the third reaching the start.
    expect(gateway.requests.filter((to) => to === undefined)).toHaveLength(2);
    expect(wait).toHaveBeenCalledTimes(4);
    // MSFT was followed for the harvest and let go; AAPL was the desk's already.
    expect(gateway.unfollowed).toEqual(['MSFT']);
    const status = harvester.status();
    expect(status.done).toBe(2);
    expect(status.failed).toHaveLength(LAB_UNIVERSE.length - 2);
    expect(status.failed.find((f) => f.symbol === 'NVDA')).toMatchObject({ error: expect.stringContaining('introuvable') });
    expect(store.symbols.get('NVDA')).toMatchObject({ failed: expect.stringContaining('introuvable'), bars: 0 });
  });

  it('runs again for the stocks not done, and leaves the done ones alone', async () => {
    const gateway = scriptedGateway();
    const harvester = createHarvester({ store, gateway, now: () => 1, log: () => undefined, wait: async () => undefined });
    harvester.start();
    await vi.waitFor(() => expect(harvester.status().running).toBe(false));
    const asked = gateway.requests.length;
    harvester.start();
    await vi.waitFor(() => expect(harvester.status().running).toBe(false));
    expect(gateway.requests.length).toBe(asked);
  });
});
