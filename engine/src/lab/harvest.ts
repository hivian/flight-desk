import { LAB_DEFAULTS, type HarvestStatus } from '../../../shared/lab.ts';
import { LAB_UNIVERSE, type LabUniverseItem } from '../../../shared/lab-universe.ts';
import { isCurrency, type Company } from '../../../shared/schemas.ts';
import { parisTime } from '../../../shared/time.ts';
import type { BrokerGateway } from '../broker/gateway.ts';
import type { LabStore } from './lab-store.ts';
import { DEFAULT_TICK } from '../../../shared/risk.ts';

export type Harvester = ReturnType<typeof createHarvester>;

type Deps = {
  store: LabStore;
  // Read only: follow, bars, unfollow. Nothing is placed.
  gateway: Pick<BrokerGateway, 'instruments' | 'follow' | 'unfollow' | 'bars'>;
  now: () => number;
  log: (line: string) => void;
  // A company's dated events by ISIN (Eulerpool), kept with the bars for the guard and the dividends; none without the key.
  company?: (isin: string) => Promise<Company | null>;
  // Between two pages: IBKR paces its history requests.
  paceMs?: number;
  wait?: (ms: number) => Promise<void>;
};

const DEFAULT_PACE_MS = 1000;
// Pages of daily bars per stock: a guard against a broker that never reaches the start.
const MAX_PAGES = 30;

// The universe's daily bars, read once from the broker and kept: each stock paged back to LAB_DEFAULTS.historyFrom.
// Runs again for the stocks not yet done; a stock the broker refuses is marked and skipped.
export function createHarvester({ store, gateway, now, log, company = async () => null, paceMs = DEFAULT_PACE_MS, wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }: Deps) {
  const from = parisTime(LAB_DEFAULTS.historyFrom);
  let running = false;
  let current: string | null = null;

  function status(): HarvestStatus {
    // The real universe only: the blind aliases are written from it, not harvested.
    const kept = store.symbols.all().filter((s) => LAB_UNIVERSE.some((item) => item.symbol === s.symbol));
    return {
      running,
      done: kept.filter((s) => s.harvestedAt !== null).length,
      total: LAB_UNIVERSE.length,
      current,
      failed: kept.flatMap((s) => (s.failed !== null ? [{ symbol: s.symbol, error: s.failed }] : [])),
    };
  }

  async function harvestOne(item: LabUniverseItem): Promise<void> {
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
      if (instrument.isin) {
        const profile = await company(instrument.isin).catch(() => null);
        if (profile) {
          store.events.replace(item.symbol, [
            ...profile.earnings.map((e) => ({ kind: 'report' as const, day: e.date, amount: e.epsActual })),
            ...profile.dividends.map((d) => ({ kind: 'dividend' as const, day: d.exDate, amount: d.amount })),
          ]);
        }
      }
      store.symbols.harvested(item.symbol, now());
    } finally {
      if (!known) gateway.unfollow(item.symbol);
    }
  }

  async function run(): Promise<void> {
    for (const item of LAB_UNIVERSE) {
      if (store.symbols.get(item.symbol)?.harvestedAt != null) continue;
      current = item.symbol;
      try {
        await harvestOne(item);
      } catch (failure) {
        const error = failure instanceof Error ? failure.message : String(failure);
        store.symbols.upsert({ symbol: item.symbol, name: item.name, currency: item.currency as 'EUR' | 'USD', exchange: item.primaryExchange, minTick: DEFAULT_TICK });
        store.symbols.failed(item.symbol, error);
        log(`Labo : récolte de ${item.symbol} en échec : ${error}`);
      }
    }
  }

  return {
    status,
    // Starts the harvest when none runs; the status comes back at once, the work goes on behind.
    start(): HarvestStatus {
      if (!running) {
        running = true;
        void run().finally(() => {
          running = false;
          current = null;
        });
      }
      return status();
    },
  };
}
