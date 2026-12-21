import Database from 'better-sqlite3';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LAB_DEFAULTS } from '../../../shared/lab.ts';
import { BLIND_UNIVERSE, LAB_UNIVERSE } from '../../../shared/lab-universe.ts';
import type { Bar, Company, Instrument, WatchItem } from '../../../shared/schemas.ts';
import { DAY_MS, deskTime } from '../../../shared/time.ts';
import { openDatabase, type Db } from '../db/database.ts';
import { buildBlind } from './blind.ts';
import { createHarvester } from './harvest.ts';
import { createLabStore, type LabStore } from './lab-store.ts';

const FROM = deskTime(LAB_DEFAULTS.historyFrom);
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

  it('reads the bars from Alpaca once its keys are set, marks them so, and replaces IBKR’s only when asked, keeping them apart', async () => {
    const gateway = scriptedGateway();
    const ibkr = createHarvester({ store, gateway, now: () => 1, log: () => undefined, wait: async () => undefined });
    ibkr.start();
    await vi.waitFor(() => expect(ibkr.status().running).toBe(false));
    expect(store.symbols.get('MSFT')).toMatchObject({ source: 'ibkr', adjustment: 'split', bars: 500 });

    // Alpaca's bars: a close of 1000 + i, up to yesterday, New York's date.
    const at = Date.parse('2026-12-21T15:00:00Z');
    const untils: number[] = [];
    const alpacaBars: Bar[] = ALL.slice(100, 400).map((bar) => ({ ...bar, close: bar.close + 900 }));
    const daily = vi.fn(async (_symbol: string, from: number, until: number) => {
      untils.push(until);
      return alpacaBars.filter((bar) => bar.time >= from);
    });
    const asked = gateway.requests.length;
    const alpaca = createHarvester({ store, gateway, now: () => at, log: () => undefined, alpaca: () => daily });
    expect(alpaca.status()).toMatchObject({ source: 'alpaca', sources: ['ibkr'] });
    alpaca.start();
    await vi.waitFor(() => expect(alpaca.status().running).toBe(false));
    // The stocks done stay IBKR's; the others come from Alpaca, without the gateway.
    expect(gateway.requests.length).toBe(asked);
    expect(daily).toHaveBeenCalledTimes(LAB_UNIVERSE.length - 2);
    expect(untils.every((until) => until === Date.UTC(2026, 11, 21))).toBe(true);
    expect(store.symbols.get('NVDA')).toMatchObject({ source: 'alpaca', adjustment: 'split', currency: 'USD', bars: 300, failed: null, harvestedAt: at });
    expect(store.symbols.get('MSFT')).toMatchObject({ source: 'ibkr', bars: 500 });
    expect(alpaca.status().sources).toEqual(['alpaca', 'ibkr']);

    // Asked to replace: IBKR's bars kept apart with their source, Alpaca's in their place. The runs keep IBKR's.
    const run = db.prepare("INSERT INTO lab_run (id, name, created_at, capital, base_currency, fx_json, start_time, clock, status, max_turns, limits_json, cash) VALUES (?, ?, 1, 10000, 'USD', '{}', 0, 0, ?, 100, '{}', 10000)");
    run.run('done', 'Fini', 'done');
    run.run('paused', 'En pause', 'paused');
    buildBlind(store);
    const alias = BLIND_UNIVERSE.find((item) => item.source === 'MSFT')!.symbol;
    expect(store.symbols.get(alias)).toMatchObject({ source: 'ibkr', bars: 500 });
    alpaca.start({ replace: true });
    await vi.waitFor(() => expect(alpaca.status().running).toBe(false));
    expect(store.symbols.get('MSFT')).toMatchObject({ source: 'alpaca', bars: 300, from: FROM });
    expect(store.barsOf('alpaca').lastClose('MSFT', Number.MAX_SAFE_INTEGER)).toBe(alpacaBars.at(-1)!.close);
    const kept = db.prepare<[string, string], { symbol: string; source: string; adjustment: string; n: number; last: number }>('SELECT symbol, source, adjustment, count(*) AS n, max(close) AS last FROM lab_bar_replaced WHERE symbol IN (?, ?) GROUP BY symbol, source, adjustment ORDER BY symbol').all('AAPL', 'MSFT');
    expect(kept).toEqual([
      { symbol: 'AAPL', source: 'ibkr', adjustment: 'split', n: 500, last: ALL.at(-1)!.close },
      { symbol: 'MSFT', source: 'ibkr', adjustment: 'split', n: 500, last: ALL.at(-1)!.close },
    ]);
    // Its blind alias follows at once, its old bars kept apart too.
    expect(store.symbols.get(alias)).toMatchObject({ source: 'alpaca', bars: 300 });
    expect(db.prepare<[string], { n: number }>('SELECT count(*) AS n FROM lab_bar_replaced WHERE symbol = ?').get(alias)!.n).toBe(500);
    expect(alpaca.status().sources).toEqual(['alpaca']);
    // The runs keep the source they were made on, done or paused: IBKR's bars, read from the archive.
    expect(store.runs.all().map((r) => [r.id, r.barSource])).toEqual(expect.arrayContaining([['done', 'ibkr'], ['paused', 'ibkr']]));
    const archived = store.barsOf('ibkr');
    expect(archived.lastClose('MSFT', Number.MAX_SAFE_INTEGER)).toBe(ALL.at(-1)!.close);
    expect(archived.upTo(alias, Number.MAX_SAFE_INTEGER, 1000)).toHaveLength(500);
    expect(archived.nextTime({ from: 0, to: Number.MAX_SAFE_INTEGER }, ALL.at(-2)!.time)).toBe(ALL.at(-1)!.time);
    // MRK's bars start at Organon's spin-off, which Alpaca does not adjust for.
    expect(daily.mock.calls.find(([symbol]) => symbol === 'MRK')![1]).toBe(deskTime('2021-06-03'));
  });

  it('writes a stock’s new bars with their source at once, one harvest at a time over the desks; a failed replace keeps the old bars whole, told and asked again', async () => {
    const gateway = scriptedGateway();
    const ibkr = createHarvester({ store, gateway, now: () => 1, log: () => undefined, wait: async () => undefined });
    ibkr.start();
    await vi.waitFor(() => expect(ibkr.status().running).toBe(false));
    const ibkrClose = ALL.at(-1)!.close;
    // Alpaca's bars 1000 higher, Apple's refused; Microsoft's events held back, the harvest waiting on them.
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const daily = vi.fn(async (symbol: string) => {
      if (symbol === 'AAPL') throw new Error('Alpaca a répondu 500');
      return ALL.slice(100).map((bar) => ({ ...bar, close: bar.close + 1000 }));
    });
    const company = async (isin: string) => {
      if (isin === 'US5949181045') await held;
      return null;
    };
    const first = createHarvester({ store, gateway, now: () => 2, log: () => undefined, company, alpaca: () => daily });
    first.start({ replace: true });
    // Mid-harvest: Microsoft's row says Alpaca with Alpaca's bars, and a run on IBKR's still reads IBKR's.
    await vi.waitFor(() => expect(store.symbols.get('MSFT')).toMatchObject({ source: 'alpaca', bars: 500 }));
    expect(store.barsOf('ibkr').lastClose('MSFT', Number.MAX_SAFE_INTEGER)).toBe(ibkrClose);
    expect(store.barsOf('alpaca').lastClose('MSFT', Number.MAX_SAFE_INTEGER)).toBe(ibkrClose + 1000);
    // Another desk's harvester (the account switched meanwhile) waits for this one.
    const second = createHarvester({ store, gateway, now: () => 3, log: () => undefined, alpaca: () => daily });
    expect(second.start({ replace: true }).running).toBe(true);
    release();
    await vi.waitFor(() => expect(first.status().running).toBe(false));
    expect(daily.mock.calls.filter(([symbol]) => symbol === 'MSFT')).toHaveLength(1);
    // Archived once, under the source the bars had.
    expect(db.prepare("SELECT source, count(*) AS n FROM lab_bar_replaced WHERE symbol = 'MSFT' GROUP BY source").all()).toEqual([{ source: 'ibkr', n: 500 }]);
    // Apple refused: IBKR's bars whole and read, its alias built on them, the failure told, Apple asked again next time.
    expect(store.symbols.get('AAPL')).toMatchObject({ source: 'ibkr', bars: 500, harvestedAt: 1, failed: expect.stringContaining('500') });
    expect(store.barsOf('ibkr').lastClose('AAPL', Number.MAX_SAFE_INTEGER)).toBe(ibkrClose);
    expect(store.symbols.get(BLIND_UNIVERSE.find((item) => item.source === 'AAPL')!.symbol)).toMatchObject({ source: 'ibkr', bars: 500 });
    expect(first.status().failed).toContainEqual({ symbol: 'AAPL', error: expect.stringContaining('500') });
    const again = createHarvester({ store, gateway, now: () => 4, log: () => undefined, alpaca: () => async () => ALL.slice(100) });
    again.start({ replace: true });
    await vi.waitFor(() => expect(again.status().running).toBe(false));
    expect(store.symbols.get('AAPL')).toMatchObject({ source: 'alpaca', failed: null, harvestedAt: 4 });
  });

  it('reads the companies’ events by the universe’s ISINs, and fills them for the stocks harvested without them, their bars untouched', async () => {
    const gateway = scriptedGateway();
    const ibkr = createHarvester({ store, gateway, now: () => 1, log: () => undefined, wait: async () => undefined });
    ibkr.start();
    await vi.waitFor(() => expect(ibkr.status().running).toBe(false));
    expect(store.events.of('MSFT')).toEqual([]);
    expect(store.symbols.get('MSFT')).toMatchObject({ isin: null, bars: 500 });
    const asked: string[] = [];
    const company = async (isin: string): Promise<Company | null> => {
      asked.push(isin);
      if (isin !== 'US5949181045') return null;
      return { name: 'Microsoft', sector: null, industry: null, country: null, employees: null, website: null, earnings: [{ date: '2019-01-30', epsActual: 1.1, epsEstimate: 1.09 }], dividends: [{ exDate: '2019-02-20', payDate: null, amount: 0.46 }, { exDate: '2019-05-15', payDate: null, amount: 1.84 }, { exDate: '2019-05-16', payDate: null, amount: 0.46 }], splits: [] };
    };
    const later = createHarvester({ store, gateway, now: () => 2, log: () => undefined, company });
    later.fillEvents();
    await vi.waitFor(() => expect(later.status().running).toBe(false));
    // The two stocks harvested asked by their ISIN; Apple's gave nothing and is asked again the next time.
    expect(asked.sort()).toEqual(['US0378331005', 'US5949181045']);
    expect(store.events.of('MSFT')).toEqual([
      { symbol: 'MSFT', kind: 'report', day: '2019-01-30', amount: 1.1, knownAt: 2 },
      { symbol: 'MSFT', kind: 'dividend', day: '2019-02-20', amount: 0.46, knownAt: 2 },
      // Listed twice a day apart, the first one unadjusted: the later kept.
      { symbol: 'MSFT', kind: 'dividend', day: '2019-05-16', amount: 0.46, knownAt: 2 },
    ]);
    expect(store.symbols.get('MSFT')).toMatchObject({ isin: 'US5949181045', bars: 500, harvestedAt: 1 });
    expect(store.symbols.get('AAPL')).toMatchObject({ isin: null });
    const alias = BLIND_UNIVERSE.find((item) => item.source === 'MSFT')!.symbol;
    expect(store.events.of(alias).map((event) => [event.kind, event.knownAt])).toEqual([['report', 2], ['dividend', 2], ['dividend', 2]]);
    asked.length = 0;
    later.fillEvents();
    await vi.waitFor(() => expect(later.status().running).toBe(false));
    expect(asked).toEqual(['US0378331005']);
  });
});

// The migration that records where the lab's bars come from.
const BAR_SOURCE = 51;
const MIGRATIONS = new URL('../db/migrations/', import.meta.url);

describe('migration 051 on a lab harvested before it', () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it('marks every stock and run IBKR’s, split-adjusted, and keeps every bar as it was', () => {
    dir = mkdtempSync(join(tmpdir(), 'flight-desk-lab-'));
    const path = join(dir, 'desk-lab.db');
    const before = new Database(path);
    before.transaction(() => {
      for (const file of readdirSync(MIGRATIONS).sort()) {
        if (Number(/^(\d+)-/.exec(file)?.[1]) < BAR_SOURCE) before.exec(readFileSync(new URL(file, MIGRATIONS), 'utf8'));
      }
    })();
    before.pragma(`user_version = ${BAR_SOURCE - 1}`);
    before.prepare("INSERT INTO lab_symbol (symbol, name, currency, exchange, min_tick, isin, harvested_at) VALUES ('AAPL', 'Apple', 'USD', 'NASDAQ', 0.01, NULL, 5)").run();
    const bar = before.prepare('INSERT INTO lab_bar (symbol, time, open, high, low, close, volume) VALUES (?, ?, ?, ?, ?, ?, ?)');
    for (const b of ALL.slice(100, 110)) bar.run('AAPL', b.time, b.open, b.high, b.low, b.close, b.volume);
    before
      .prepare("INSERT INTO lab_run (id, name, created_at, capital, base_currency, fx_json, start_time, clock, status, max_turns, limits_json, cash) VALUES ('r1', 'Recherche', 1, 10000, 'USD', '{}', ?, ?, 'done', 100, '{}', 10000)")
      .run(FROM, FROM);
    before.close();

    const after = openDatabase(path);
    const lab = createLabStore(after);
    expect(lab.symbols.get('AAPL')).toMatchObject({ source: 'ibkr', adjustment: 'split', bars: 10, harvestedAt: 5 });
    expect(lab.barsOf('ibkr').lastClose('AAPL', Number.MAX_SAFE_INTEGER)).toBe(ALL[109]!.close);
    expect(lab.runs.get('r1')).toMatchObject({ barSource: 'ibkr', companyEvents: false });
    after.close();
  });
});

