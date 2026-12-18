import type { Quote } from '../../../shared/schemas.ts';
import type { BrokerGateway } from './gateway.ts';

// Quotes go out at most once a second: a liquid stock ticks many times a second at IBKR.
const FLUSH_MS = 1000;
// A last price older than this is no market price any more: an order at the market or a stop entry is not measured
// against it.
export const QUOTE_FRESH_MS = 60_000;

// The last quote of each stock, and the ones changed since the last flush for the pages that watch them.
export function createQuoteFeed(gateway: Pick<BrokerGateway, 'onQuote'>, now: () => number = Date.now) {
  const quotes = new Map<string, Quote>();
  const received = new Map<string, number>();
  const fresh = new Map<string, Quote>();
  const watchers = new Set<(changed: Quote[]) => void>();
  const stop = gateway.onQuote((quote) => {
    quotes.set(quote.symbol, quote);
    received.set(quote.symbol, now());
    fresh.set(quote.symbol, quote);
  });
  const flush = setInterval(() => {
    if (fresh.size === 0) return;
    const changed = [...fresh.values()];
    fresh.clear();
    for (const watcher of watchers) watcher(changed);
  }, FLUSH_MS);
  flush.unref();
  return {
    // The last price received within the last minute, null otherwise.
    last: (symbol: string) => (now() - (received.get(symbol) ?? -Infinity) <= QUOTE_FRESH_MS ? (quotes.get(symbol)?.last ?? null) : null),
    all: () => [...quotes.values()],
    watch(watcher: (changed: Quote[]) => void): () => void {
      watchers.add(watcher);
      return () => watchers.delete(watcher);
    },
    close() {
      clearInterval(flush);
      stop();
    },
  };
}
export type QuoteFeed = ReturnType<typeof createQuoteFeed>;
