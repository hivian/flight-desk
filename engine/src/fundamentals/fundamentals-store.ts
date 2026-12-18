import type { Fundamentals } from '../../../shared/schemas.ts';
import { fetchStatements, quarterSeries, REQUESTS_PER_FETCH } from './eulerpool.ts';
import { createIsinCache } from './isin-cache.ts';

export { BUDGET_SPENT, MONTHLY_CAP, NO_KEY, UNKNOWN_STOCK } from './isin-cache.ts';

type Options = { fetch?: typeof fetchStatements; now?: () => number };

// A stock's fundamentals for the chart, by ISIN: the statements kept a week in data/fundamentals/<ISIN>.json, the
// quarters worked out at each read.
export function createFundamentalsStore(dir: string, key: string | null | (() => string | null), { fetch = fetchStatements, now }: Options = {}) {
  const cache = createIsinCache(dir, key, { suffix: '', fetch, cost: REQUESTS_PER_FETCH, now });
  return {
    get: async (isin: string): Promise<Fundamentals> => quarterSeries(await cache.get(isin)),
    requestsThisMonth: cache.requestsThisMonth,
    get configured() {
      return cache.configured;
    },
  };
}
export type FundamentalsStore = ReturnType<typeof createFundamentalsStore>;
