import { API } from '../../../shared/api.ts';
import type { FundamentalQuarter, Fundamentals } from '../../../shared/schemas.ts';
import { errorText, getJson } from '../api.ts';

// A stock's fundamentals, asked once for the page's life: they change once a quarter, the engine keeps them a week.
// A failure is kept a minute only: Eulerpool's 503 of a moment left the indicator empty until a reload (1 Dec. 2026);
// the engine answers a stock in failure from memory, at no cost, until its own retry. Its reason stays readable for
// the indicator's legend, until the fundamentals come.
const FAILED_FOR_MS = 60_000;
const loaded = new Map<string, Promise<Fundamentals | null>>();
const failures = new Map<string, string>();
export const fundamentalsFailure = (symbol: string): string | null => failures.get(symbol) ?? null;
export function fundamentalsOf(symbol: string): Promise<Fundamentals | null> {
  const cached = loaded.get(symbol);
  if (cached) return cached;
  const loading = getJson<Fundamentals>(`${API.fundamentals}?symbol=${encodeURIComponent(symbol)}`).then(
    (found) => {
      failures.delete(symbol);
      return found;
    },
    (failure: unknown) => {
      failures.set(symbol, errorText(failure));
      setTimeout(() => loaded.delete(symbol), FAILED_FOR_MS);
      return null;
    },
  );
  loaded.set(symbol, loading);
  return loading;
}

// The quarter a bar falls in: the last one closed by its time, none before the first.
export function quarterAt(quarters: readonly FundamentalQuarter[], time: number): FundamentalQuarter | null {
  let found: FundamentalQuarter | null = null;
  for (const quarter of quarters) {
    if (Date.parse(`${quarter.period}T23:59:59Z`) > time) break;
    found = quarter;
  }
  return found;
}
