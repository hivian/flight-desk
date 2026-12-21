import { BLIND_SHIFT_DAYS, BLIND_SHIFT_MS, BLIND_UNIVERSE } from '../../../shared/lab-universe.ts';
import { LAB_DEFAULTS } from '../../../shared/lab.ts';
import { addDays, deskTime } from '../../../shared/time.ts';
import type { Era, LabStore } from './lab-store.ts';

// Where the blind history starts: the real one ends decades before.
const BLIND_ERA_START = deskTime(LAB_DEFAULTS.historyFrom) + BLIND_SHIFT_MS;
export const eraOf = (blind: boolean): Era => (blind ? { from: BLIND_ERA_START, to: Number.MAX_SAFE_INTEGER } : { from: 0, to: BLIND_ERA_START });
// Each alias starts at this price: a price level names no stock and no year.
const START_PRICE = 100;

// The blind history, written beside the real one from it: every harvested stock under its alias, its prices rescaled to
// start at START_PRICE (the volume the other way, so the dollar volume and the liquidity floor stay as they were), its
// bars and its dividends moved BLIND_SHIFT_DAYS on, its reports' dates too but not their figures. Done again at each
// blind run's creation: the same rows for what was there, the new ones for a history harvested since.
// ponytail: the per-share commission reads the rescaled share counts; a dollar minimum dominates at the lab's sizes.
export function buildBlind(store: LabStore): number {
  let built = 0;
  for (const item of BLIND_UNIVERSE) {
    const real = store.symbols.get(item.source);
    // A stock harvested whose replace failed since keeps its bars: its alias too.
    if (!real || real.harvestedAt === null) continue;
    const bars = store.bars.between(item.source, 0, Number.MAX_SAFE_INTEGER);
    const first = bars[0];
    if (!first || !(first.close > 0)) continue;
    const scale = START_PRICE / first.close;
    // An alias whose stock was harvested again from another source: its bars archived and written anew, as the stock's.
    const alias = store.symbols.get(item.symbol);
    store.symbols.upsert({ symbol: item.symbol, name: item.name, currency: real.currency, exchange: item.primaryExchange, minTick: real.minTick * scale, isin: null });
    const blindBars = bars.map((bar) => ({ time: bar.time + BLIND_SHIFT_MS, open: bar.open * scale, high: bar.high * scale, low: bar.low * scale, close: bar.close * scale, volume: bar.volume / scale }));
    store.bars.harvest(item.symbol, blindBars, { at: real.harvestedAt, source: real.source, adjustment: real.adjustment, replace: alias?.harvestedAt != null && alias.source !== real.source });
    store.events.replace(
      item.symbol,
      store.events.of(item.source).map((event) => ({ kind: event.kind, day: addDays(event.day, BLIND_SHIFT_DAYS), amount: event.kind === 'dividend' && event.amount !== null ? event.amount * scale : null, knownAt: event.knownAt })),
      real.harvestedAt,
    );
    built++;
  }
  return built;
}
