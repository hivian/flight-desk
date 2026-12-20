import { LAB_DEFAULTS, type HarvestStatus, type LabBarSource } from '../../../shared/lab.ts';
import { LAB_UNIVERSE, type LabUniverseItem } from '../../../shared/lab-universe.ts';
import { isCurrency, type Bar, type Company } from '../../../shared/schemas.ts';
import { deskTime } from '../../../shared/time.ts';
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
  // A company's dated events by ISIN (Eulerpool), kept with the bars for the guard and the dividends; none without the key.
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

type Harvested = { source: LabBarSource; adjustment: string; isin: string | null };

// The universe's daily bars, read once and kept: each stock from LAB_DEFAULTS.historyFrom, from Alpaca when its keys are
// set (no pacing, no gateway), from the broker otherwise. Runs again for the stocks not yet done; a stock refused is
// marked and skipped. Bars already harvested are never rewritten, unless the trader asks to harvest them again from
// Alpaca (`replace`): the old ones are then archived (lab_bar_replaced) for the runs that played on them.
export function createHarvester({ store, gateway, now, log, company = async () => null, alpaca = () => null, paceMs = DEFAULT_PACE_MS, wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }: Deps) {
  const from = deskTime(LAB_DEFAULTS.historyFrom);
  let running = false;
  let current: string | null = null;

  function status(): HarvestStatus {
    // The real universe only: the blind aliases are written from it, not harvested.
    const kept = store.symbols.all().filter((s) => LAB_UNIVERSE.some((item) => item.symbol === s.symbol));
    const harvested = kept.filter((s) => s.harvestedAt !== null);
    return {
      running,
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
    store.symbols.upsert({ symbol: item.symbol, name: item.name, currency: instrument.currency, exchange: instrument.exchange, minTick: instrument.minTick, isin: instrument.isin });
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
    return { source: simulated ? 'simulated' : 'ibkr', adjustment: simulated ? SIMULATED_ADJUSTMENT : IBKR_ADJUSTMENT, isin: instrument.isin };
  }

  // Alpaca's bars up to yesterday: today's is still forming, and its last 15 minutes are not served to the free plan.
  async function fromAlpaca(item: LabUniverseItem, daily: AlpacaDaily, replace: boolean): Promise<Harvested> {
    const at = now();
    const bars = await daily(item.symbol, from, bucketOf(at, '1D'));
    if (bars.length === 0) throw new Error(`Alpaca : aucune bougie pour ${item.symbol}`);
    const kept = store.symbols.get(item.symbol);
    store.symbols.upsert({ symbol: item.symbol, name: item.name, currency: 'USD', exchange: item.primaryExchange, minTick: kept?.minTick ?? DEFAULT_TICK });
    if (replace && kept?.harvestedAt != null) store.bars.replace(item.symbol, bars, at);
    else store.bars.insert(item.symbol, bars);
    return { source: 'alpaca', adjustment: ALPACA_ADJUSTMENT, isin: kept?.isin ?? null };
  }

  async function harvestOne(item: LabUniverseItem, daily: AlpacaDaily | null, replace: boolean): Promise<void> {
    const { source, adjustment, isin } = daily ? await fromAlpaca(item, daily, replace) : await fromBroker(item);
    if (isin) {
      const profile = await company(isin).catch(() => null);
      if (profile) {
        store.events.replace(item.symbol, [
          ...profile.earnings.map((e) => ({ kind: 'report' as const, day: e.date, amount: e.epsActual })),
          ...profile.dividends.map((d) => ({ kind: 'dividend' as const, day: d.exDate, amount: d.amount })),
        ]);
      }
    }
    store.symbols.harvested(item.symbol, now(), source, adjustment);
  }

  async function run(daily: AlpacaDaily | null, replace: boolean): Promise<void> {
    for (const item of LAB_UNIVERSE) {
      const kept = store.symbols.get(item.symbol);
      if (kept?.harvestedAt != null && !(replace && kept.source !== 'alpaca')) continue;
      current = item.symbol;
      try {
        await harvestOne(item, daily, replace);
      } catch (failure) {
        const error = failure instanceof Error ? failure.message : String(failure);
        if (!kept) store.symbols.upsert({ symbol: item.symbol, name: item.name, currency: item.currency as 'EUR' | 'USD', exchange: item.primaryExchange, minTick: DEFAULT_TICK });
        store.symbols.failed(item.symbol, error);
        log(`Labo : récolte de ${item.symbol} en échec : ${error}`);
      }
    }
    // The blind aliases written again from the new bars at once, not at the next blind run: a run paused plays on them.
    if (replace) buildBlind(store);
  }

  return {
    status,
    // Starts the harvest when none runs; the status comes back at once, the work goes on behind. `replace`: the stocks
    // harvested from another source read again from Alpaca, which needs its keys (the route checks).
    start({ replace = false }: { replace?: boolean } = {}): HarvestStatus {
      const daily = alpaca();
      if (!running) {
        running = true;
        // A run not over plays on the new bars from its clock on: it says so.
        if (replace && daily) {
          for (const run of store.runs.all()) if (run.status !== 'done' && !run.barSources.includes('alpaca')) store.runs.update(run.id, { barSources: [...run.barSources, 'alpaca' as const].sort() });
        }
        void run(daily, replace && daily !== null).finally(() => {
          running = false;
          current = null;
        });
      }
      return status();
    },
  };
}
