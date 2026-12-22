import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { z } from 'zod';
import { t } from '../../../shared/i18n.ts';
import { LAB_UNIVERSE } from '../../../shared/lab-universe.ts';
import { isIsin } from '../../../shared/schemas.ts';

// The ISIN of a US stock, by which Eulerpool's reports and statements are asked for, on the Simulation where Alpaca
// names none. The lab universe's first (each checked against OpenFIGI); else Eulerpool's search with the trader's key,
// once per stock ever, a miss kept as well as a find, in `file`. A result is taken only on the stock's own ticker with
// a US ISIN, never the first hit; two such answers are no answer. A plan that refuses the search (401, 403, 404) stops
// it until the engine restarts, told once; a failure of a moment is no answer, asked again next time.
const SEARCH_URL = 'https://api.eulerpool.com/api/1/equity/search';
const TIMEOUT_MS = 10_000;
const REFUSED = new Set([401, 403, 404]);
const Result = z.object({ ticker: z.string().nullish(), isin: z.string().nullish() });
const Answer = z.object({ results: z.union([z.array(Result), Result]).nullish() });

export type UsIsins = { known: (symbol: string) => string | null; resolve: (symbol: string) => Promise<string | null> };

export function createUsIsins({ file, key, fetcher = fetch, log }: { file: string; key: () => string | null; fetcher?: typeof fetch; log: (line: string) => void }): UsIsins {
  const kept = readKept(file);
  const asking = new Map<string, Promise<string | null>>();
  let refused = false;
  const universe = (symbol: string) => LAB_UNIVERSE.find((item) => item.symbol === symbol)?.isin ?? null;

  async function search(symbol: string, token: string): Promise<string | null> {
    const response = await fetcher(`${SEARCH_URL}?q=${encodeURIComponent(symbol)}`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(TIMEOUT_MS) }).catch(() => null);
    if (response === null) return null;
    if (REFUSED.has(response.status)) {
      if (!refused) log(t('Eulerpool refuse sa recherche ({status}) avec cette clé : les ISIN des actions hors de la liste du poste ne sont plus cherchés jusqu’au redémarrage.', { status: response.status }));
      refused = true;
      return null;
    }
    if (!response.ok) return null;
    const answer = Answer.safeParse(await response.json().catch(() => null));
    if (!answer.success) return null;
    const results = answer.data.results;
    const isins = new Set((Array.isArray(results) ? results : results ? [results] : []).filter((r) => r.ticker === symbol && r.isin?.startsWith('US') && isIsin(r.isin)).map((r) => r.isin!));
    const found = isins.size === 1 ? [...isins][0]! : null;
    kept[symbol] = found;
    writeKept(file, kept);
    return found;
  }

  return {
    known: (symbol) => universe(symbol) ?? kept[symbol] ?? null,
    resolve(symbol) {
      const known = universe(symbol);
      if (known !== null || Object.hasOwn(kept, symbol)) return Promise.resolve(known ?? kept[symbol] ?? null);
      const token = key();
      if (refused || token === null) return Promise.resolve(null);
      const running = asking.get(symbol) ?? search(symbol, token).finally(() => asking.delete(symbol));
      asking.set(symbol, running);
      return running;
    },
  };
}

function readKept(file: string): Record<string, string | null> {
  try {
    const parsed = z.record(z.string(), z.string().nullable()).safeParse(JSON.parse(readFileSync(file, 'utf8')));
    return parsed.success ? parsed.data : {};
  } catch {
    return {};
  }
}

function writeKept(file: string, kept: Record<string, string | null>): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(kept, null, 2)}\n`, { mode: 0o600 });
}
