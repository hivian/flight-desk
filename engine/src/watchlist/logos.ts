import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Companies' logos for the lists, fetched once from public sources by ticker and kept on disk: the page asks the desk,
// never a third party. A ticker no source knows is remembered for a while, then asked again.
const SOURCES: { url: (ticker: string) => string; type: string; extension: string }[] = [
  { url: (ticker) => `https://assets.parqet.com/logos/symbol/${ticker}`, type: 'image/svg+xml', extension: 'svg' },
  { url: (ticker) => `https://financialmodelingprep.com/image-stock/${ticker}.png`, type: 'image/png', extension: 'png' },
];
const NONE_KEPT_MS = 7 * 24 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 8_000;
const MAX_BYTES = 200_000;

// IBKR's primary exchanges, by the suffix the public sources write after the ticker; the US ones take none.
const SUFFIX: Record<string, string> = {
  SBF: '.PA',
  AEB: '.AS',
  'ENEXT.BE': '.BR',
  IBIS: '.DE',
  FWB: '.DE',
  XETRA: '.DE',
  LSE: '.L',
  BVME: '.MI',
  BM: '.MC',
  EBS: '.SW',
};

// What a route may ask: a ticker and an exchange as IBKR writes them, nothing that reaches outside the cache.
const TICKER = /^[A-Z0-9][A-Z0-9.-]{0,11}$/;
const EXCHANGE = /^[A-Z][A-Z0-9.]{0,11}$/;

export type Logo = { body: Buffer; type: string };
type Fetch = (url: string, init: { signal: AbortSignal }) => Promise<Response>;

export function createLogoStore(dir: string, fetchLogo: Fetch = fetch, now: () => number = Date.now) {
  mkdirSync(dir, { recursive: true });
  return async function logo(symbol: string, exchange: string): Promise<Logo | null> {
    if (!TICKER.test(symbol) || (exchange !== '' && !EXCHANGE.test(exchange))) return null;
    const ticker = `${symbol}${SUFFIX[exchange] ?? ''}`;
    for (const source of SOURCES) {
      const file = join(dir, `${ticker}.${source.extension}`);
      if (existsSync(file)) return { body: readFileSync(file), type: source.type };
    }
    const none = join(dir, `${ticker}.none`);
    if (existsSync(none) && now() - statSync(none).mtimeMs < NONE_KEPT_MS) return null;
    for (const source of SOURCES) {
      const response = await fetchLogo(source.url(ticker), { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) }).catch(() => null);
      if (!response?.ok || !response.headers.get('content-type')?.startsWith(source.type)) continue;
      const body = Buffer.from(await response.arrayBuffer());
      if (body.length === 0 || body.length > MAX_BYTES) continue;
      writeFileSync(join(dir, `${ticker}.${source.extension}`), body);
      return { body, type: source.type };
    }
    writeFileSync(none, '');
    return null;
  };
}
export type LogoStore = ReturnType<typeof createLogoStore>;
