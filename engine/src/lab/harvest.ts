import { LAB_DEFAULTS, type HarvestStatus, type LabBarSource } from '../../../shared/lab.ts';
import { LAB_UNIVERSE, type LabUniverseItem } from '../../../shared/lab-universe.ts';
import { isCurrency, type Bar, type Company } from '../../../shared/schemas.ts';
import { daysUntil, deskTime } from '../../../shared/time.ts';
import { ALPACA_ADJUSTMENT, bucketOf } from '../broker/alpaca-market.ts';
import type { BrokerGateway } from '../broker/gateway.ts';
import { buildBlind } from './blind.ts';
import type { LabStore } from './lab-store.ts';
import { DEFAULT_TICK } from '../../../shared/risk.ts';

export type Harvester = ReturnType<typeof createHarvester>;
// A stock's daily bars from Alpaca, between two moments.
export type AlpacaDaily = (symbol: string, from: number, until: number) => Promise<Bar[]>;

type Deps = {
  store: LabStore;
  // Read only: follow, bars, unfollow. Nothing is placed.
  gateway: Pick<BrokerGateway, 'instruments' | 'follow' | 'unfollow' | 'bars'>;
  now: () => number;
  log: (line: string) => void;
  // A company's dated events by ISIN (Eulerpool), all of them since the history's start, kept with the bars for the
  // guard and the dividends; none without the key.
  company?: (isin: string) => Promise<Company | null>;
  // Alpaca's daily bars, read at each harvest; null without its keys, the broker's bars then.
  alpaca?: () => AlpacaDaily | null;
  // Between two pages: IBKR paces its history requests.
  paceMs?: number;
  wait?: (ms: number) => Promise<void>;
};

const DEFAULT_PACE_MS = 1000;
// Pages of daily bars per stock: a guard against a broker that never reaches the start.
const MAX_PAGES = 30;
// IBKR's TRADES bars are adjusted for splits, not for dividends; the simulated ones for nothing.
const IBKR_ADJUSTMENT = 'split';
const SIMULATED_ADJUSTMENT = 'none';
// Alpaca adjusts for splits, not for spin-offs, whatever its `adjustment` says (spin-off, split,spin-off: the same closes,
// 21 Dec. 2026): a stock's days before one are on another price level, its ex-day a fall that never was (MRK, Organon
// spun off one for ten on 3 June 2021: 4.9 % too high before, the day at -2.6 % for +2.2 % adjusted). Its bars start
// on the ex-day, the days before left out rather than wrong.
const ALPACA_UNADJUSTED_SPINOFFS: Record<string, string> = { MRK: '2021-06-03' };

type Harvested = { source: LabBarSource; adjustment: string };

// Eulerpool lists a dividend twice now and then, a day apart (MA and ORCL on 9 and 10 Jan. 2025, the 9th a market
// closed), or a stray one beside it (NVDA: 0.04 on 29 May 2024, unadjusted for its split, then the real 0.01 on 11
// June): of two within this many days, the later is kept. No quarterly dividend comes sooner.
const DIVIDEND_GAP_DAYS = 20;
const dividendsOf = (company: Company) =>
  company.dividends.filter((dividend, i, all) => {
    const next = all[i + 1];
    return !next || daysUntil(next.exDate, dividend.exDate) >= DIVIDEND_GAP_DAYS;
  });

// The universe's daily bars, read once and kept: each stock from LAB_DEFAULTS.historyFrom, from Alpaca when its keys are
// set (no pacing, no gateway), from the broker otherwise. Runs again for the stocks not yet done; a stock refused is
// marked and skipped. Bars already harvested are never rewritten, unless the trader asks to harvest them again from
// Alpaca (`replace`): the old ones are then archived (lab_bar_replaced) for the runs that played on them.
export function createHarvester({ store, gateway, now, log, company = async () => null, alpaca = () => null, paceMs = DEFAULT_PACE_MS, wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }: Deps) {
  const from = deskTime(LAB_DEFAULTS.historyFrom);
  let current: string | null = null;

  function status(): HarvestStatus {
    // The real universe only: the blind aliases are written from it, not harvested.
    const kept = store.symbols.all().filter((s) => LAB_UNIVERSE.some((item) => item.symbol === s.symbol));
    const harvested = kept.filter((s) => s.harvestedAt !== null);
    return {
      running: store.harvestLock.held,
      done: harvested.length,
      total: LAB_UNIVERSE.length,
      current,
      failed: kept.flatMap((s) => (s.failed !== null ? [{ symbol: s.symbol, error: s.failed }] : [])),
      source: alpaca() ? 'alpaca' : 'ibkr',
      sources: [...new Set(harvested.map((s) => s.source))].sort(),
    };
  }

  async function fromBroker(item: LabUniverseItem): Promise<Harvested> {
    const known = gateway.instruments().find((i) => i.symbol === item.symbol);
    const instrument = known ?? (await gateway.follow(item));
    if (!isCurrency(instrument.currency)) throw new Error(`Devise ${instrument.currency}`);
    store.symbols.upsert({ symbol: item.symbol, name: item.name, currency: instrument.currency, exchange: instrument.exchange, minTick: instrument.minTick });
    try {
      let to: number | undefined;
      for (let page = 0; page < MAX_PAGES; page++) {
        const bars = await gateway.bars(item.symbol, '1D', to);
        if (bars.length === 0) break;
        store.bars.insert(item.symbol, bars.filter((bar) => bar.time >= from));
        const first = bars[0]!.time;
        if (first <= from || (to !== undefined && first >= to)) break;
        to = first;
        await wait(paceMs);
      }
    } finally {
      if (!known) gateway.unfollow(item.symbol);
    }
    const simulated = instrument.quotes === 'simulated';
    return { source: simulated ? 'simulated' : 'ibkr', adjustment: simulated ? SIMULATED_ADJUSTMENT : IBKR_ADJUSTMENT };
  }

  // Alpaca's bars up to yesterday: today's is still forming, and its last 15 minutes are not served to the free plan.
  // Written with their source at once (store.bars.harvest).
  async function fromAlpaca(item: LabUniverseItem, daily: AlpacaDaily, replace: boolean): Promise<void> {
    const at = now();
    const spinOff = ALPACA_UNADJUSTED_SPINOFFS[item.symbol];
    const bars = await daily(item.symbol, spinOff ? Math.max(from, deskTime(spinOff)) : from, bucketOf(at, '1D'));
    if (bars.length === 0) throw new Error(`Alpaca : aucune bougie pour ${item.symbol}`);
    const kept = store.symbols.get(item.symbol);
    store.symbols.upsert({ symbol: item.symbol, name: item.name, currency: 'USD', exchange: item.primaryExchange, minTick: kept?.minTick ?? DEFAULT_TICK });
    store.bars.harvest(item.symbol, bars, { at, source: 'alpaca', adjustment: ALPACA_ADJUSTMENT, replace: replace && kept?.harvestedAt != null });
  }

  // The company's reports and dividends, by its ISIN; the ISIN kept once they are, so that they are read once. False when
  // Eulerpool gave nothing (no key, a failure, a fund it does not know): asked again at the next harvest or start.
  async function events(item: LabUniverseItem): Promise<boolean> {
    const profile = item.isin ? await company(item.isin).catch(() => null) : null;
    if (!item.isin || !profile) return false;
    store.events.replace(
      item.symbol,
      [...profile.earnings.map((e) => ({ kind: 'report' as const, day: e.date, amount: e.epsActual })), ...dividendsOf(profile).map((d) => ({ kind: 'dividend' as const, day: d.exDate, amount: d.amount }))],
      now(),
    );
    store.symbols.isin(item.symbol, item.isin);
    return true;
  }

  async function harvestOne(item: LabUniverseItem, daily: AlpacaDaily | null, replace: boolean): Promise<void> {
    if (daily) await fromAlpaca(item, daily, replace);
    else {
      const { source, adjustment } = await fromBroker(item);
      store.symbols.harvested(item.symbol, now(), source, adjustment);
    }
    // Harvested already: a failure here leaves the events to the next start (missingEvents).
    await events(item);
  }

  // The events of the stocks harvested without them (every harvest before 21 Dec. 2026: no ISIN came from IBKR), their
  // bars untouched; the aliases take them over. True when some were found.
  async function missingEvents(): Promise<boolean> {
    let found = false;
    for (const item of LAB_UNIVERSE) {
      const kept = store.symbols.get(item.symbol);
      if (kept?.harvestedAt == null || kept.isin !== null) continue;
      current = item.symbol;
      if (await events(item)) found = true;
    }
    return found;
  }

  async function run(daily: AlpacaDaily | null, replace: boolean): Promise<void> {
    for (const item of LAB_UNIVERSE) {
      const kept = store.symbols.get(item.symbol);
      if (kept?.harvestedAt != null && !(replace && kept.source !== 'alpaca')) continue;
      current = item.symbol;
      try {
        await harvestOne(item, daily, replace);
      } catch (failure) {
        // A stock harvested before keeps its bars and its source whole, the failure told beside them, asked again at the
        // next replace.
        const error = failure instanceof Error ? failure.message : String(failure);
        if (!kept) store.symbols.upsert({ symbol: item.symbol, name: item.name, currency: item.currency as 'EUR' | 'USD', exchange: item.primaryExchange, minTick: DEFAULT_TICK });
        store.symbols.failed(item.symbol, error);
        log(`Labo : récolte de ${item.symbol} en échec : ${error}`);
      }
    }
    // The blind aliases written again from the new bars and events at once, not at the next blind run.
    if ((await missingEvents()) || replace) buildBlind(store);
  }

  // One job at a time on the lab, from this desk or another (store.harvestLock), the status at once and the work behind.
  function job(work: () => Promise<void>): HarvestStatus {
    if (!store.harvestLock.held) {
      store.harvestLock.held = true;
      void work().finally(() => {
        store.harvestLock.held = false;
        current = null;
      });
    }
    return status();
  }

  return {
    status,
    // Starts the harvest when none runs; the status comes back at once, the work goes on behind. `replace`: the stocks
    // harvested from another source read again from Alpaca, which needs its keys (the route checks).
    // A run keeps the bars it was created on (lab_bar_replaced), whatever is harvested since.
    start({ replace = false }: { replace?: boolean } = {}): HarvestStatus {
      const daily = alpaca();
      return job(() => run(daily, replace && daily !== null));
    },
    // At the engine's start: the events of the stocks harvested without them.
    fillEvents: (): HarvestStatus =>
      job(async () => {
        if (await missingEvents()) buildBlind(store);
      }),
  };
}
