import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DAY_MS, HOUR_MS, parisDay } from '../../../shared/time.ts';
import { msg, t } from '../../../shared/i18n.ts';

// What Eulerpool says of a stock, kept on disk by ISIN: fundamentals and company events change once a quarter, so a
// copy serves a week and is asked again only when a chart or the monitor wants it past that, never in advance for
// every stock followed. After a failure the copy kept serves and nothing is asked again within the hour; a stock
// Eulerpool does not know is kept as such for the week, asking again each hour would spend for nothing.
const KEEP_MS = 7 * DAY_MS;
const RETRY_MS = HOUR_MS;
// Eulerpool's plan allows 100 000 requests a month, a hard limit past which the chart's fundamentals die till the
// next month: the desk stops before it, on its own count, shared by every cache of the folder; the margin is for what
// the desk does not count (a call made by hand with the key).
export const MONTHLY_CAP = 90_000;
export const BUDGET_SPENT = msg('Budget mensuel de requêtes Eulerpool atteint : données servies depuis le cache seulement.');
export const NO_KEY = msg('Données indisponibles : pas de clé Eulerpool (EULERPOOL_API_KEY dans .env).');
export const UNKNOWN_STOCK = msg('Eulerpool ne connaît pas cette valeur.');
const NOT_FOUND = /répondu 404/;

type Kept<T> = { fetchedAt: number; data: T | null };
type Budget = { month: string; requests: number };
type Options<T> = {
  // The file's suffix after the ISIN: one per kind of data in the folder.
  suffix: string;
  fetch: (key: string, isin: string) => Promise<T>;
  // What one fetch costs the plan.
  cost: number;
  now?: () => number;
};

const readJson = <J>(file: string): J | null => {
  try {
    return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as J) : null;
  } catch {
    return null;
  }
};

// The month's count of requests to Eulerpool, in the folder's budget.json, shared by every cache of the folder.
function createBudget(dir: string, now: () => number = Date.now) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'budget.json');
  const month = () => parisDay(now()).slice(0, 7);
  const current = (): Budget => {
    const kept = readJson<Budget>(file);
    return kept && kept.month === month() ? kept : { month: month(), requests: 0 };
  };
  return {
    requests: () => current().requests,
    allows: (cost: number) => current().requests + cost <= MONTHLY_CAP,
    spend(cost: number) {
      const spent = current();
      writeFileSync(file, JSON.stringify({ ...spent, requests: spent.requests + cost }));
    },
  };
}

// The key read at each call: given in the page while the engine runs, it takes effect at once.
export function createIsinCache<T>(dir: string, key: string | null | (() => string | null), { suffix, fetch, cost, now = Date.now }: Options<T>) {
  const keyOf = typeof key === 'function' ? key : () => key;
  const budget = createBudget(dir, now);
  const fileOf = (isin: string) => join(dir, `${isin}${suffix}.json`);
  const failedAt = new Map<string, { at: number; failure: unknown }>();
  const inFlight = new Map<string, Promise<T>>();
  const kept = (isin: string) => readJson<Kept<T>>(fileOf(isin));
  const fresh = (copy: Kept<T> | null) => copy !== null && now() - copy.fetchedAt < KEEP_MS;
  const served = (copy: Kept<T>): T => {
    if (copy.data === null) throw new Error(t(UNKNOWN_STOCK));
    return copy.data;
  };

  // The data of a stock: the copy kept while it is fresh, Eulerpool's past that and within the budget. `renew` asks
  // Eulerpool although the copy is fresh: the day of a report, for its outcome.
  async function get(isin: string, renew = false): Promise<T> {
    const current = keyOf();
    if (!current) throw new Error(t(NO_KEY));
    const copy = kept(isin);
    const failed = failedAt.get(isin);
    const failedLately = failed !== undefined && failed.at > now() - RETRY_MS;
    if (copy && ((fresh(copy) && !renew) || failedLately)) return served(copy);
    if (failedLately) throw failed.failure;
    if (!budget.allows(cost)) {
      if (copy) return served(copy);
      throw new Error(t(BUDGET_SPENT));
    }
    const running = inFlight.get(isin);
    if (running) return running;
    const loading = (async () => {
      budget.spend(cost);
      try {
        const data = await fetch(current, isin);
        writeFileSync(fileOf(isin), JSON.stringify({ fetchedAt: now(), data } satisfies Kept<T>));
        failedAt.delete(isin);
        return data;
      } catch (failure) {
        if (failure instanceof Error && NOT_FOUND.test(failure.message)) {
          writeFileSync(fileOf(isin), JSON.stringify({ fetchedAt: now(), data: null } satisfies Kept<T>));
          throw new Error(t(UNKNOWN_STOCK), { cause: failure });
        }
        failedAt.set(isin, { at: now(), failure });
        if (copy) return served(copy);
        throw failure;
      } finally {
        inFlight.delete(isin);
      }
    })();
    inFlight.set(isin, loading);
    return loading;
  }

  // The copy kept, fresh or not, at once, with when it was fetched; none asks for one in the background, for the next
  // look.
  function peek(isin: string): { data: T; fetchedAt: number } | null {
    const copy = kept(isin);
    if (!fresh(copy) && keyOf()) void get(isin).catch(() => undefined);
    return copy?.data ? { data: copy.data, fetchedAt: copy.fetchedAt } : null;
  }

  return {
    get,
    peek,
    renew: (isin: string) => get(isin, true),
    // Whether a fresh copy is kept: asking for it costs nothing.
    has: (isin: string) => fresh(kept(isin)),
    requestsThisMonth: budget.requests,
    get configured() {
      return keyOf() !== null;
    },
  };
}
