import type { ScanCode, ScanMarket, ScanRow } from '../../../shared/schemas.ts';
import type { BrokerGateway } from './gateway.ts';

// IBKR refreshes a scan every half minute or so; a candidate needs no fresher list than this.
const SCAN_TTL_MS = 5 * 60_000;

// The broker's market scanner, for the page and for Hermes: each scan kept SCAN_TTL_MS (the same one asked meanwhile
// shares it), and one scan at a time at the broker.
export function createScanner(gateway: Pick<BrokerGateway, 'scan' | 'instruments' | 'follow'>, now: () => number) {
  const kept = new Map<string, { at: number; rows: Promise<ScanRow[]> }>();
  // Every listing a scan found, by symbol: what may be followed from it.
  const listed = new Map<string, ScanRow>();
  let turn: Promise<unknown> = Promise.resolve();
  return {
    run(code: ScanCode, market: ScanMarket): Promise<ScanRow[]> {
      const key = `${code}|${market}`;
      const found = kept.get(key);
      if (found && now() - found.at < SCAN_TTL_MS) return found.rows;
      const rows = turn.then(() => gateway.scan(code, market));
      turn = rows.catch(() => undefined);
      kept.set(key, { at: now(), rows });
      void rows.then(
        (all) => all.forEach((row) => listed.set(row.symbol, row)),
        () => kept.delete(key),
      );
      return rows;
    },
    // The listing a scan found under a symbol, followed or not.
    listing: (symbol: string): ScanRow | undefined => listed.get(symbol),
    // A stock a scan found, followed at the broker for its chart to open (the page) or its bars to be read (Hermes);
    // nothing for any other symbol, or one followed already.
    // ponytail: in no list, it stays followed until the engine restarts; release it once off the chart if they pile up.
    async follow(symbol: string): Promise<void> {
      const row = listed.get(symbol);
      if (!row || gateway.instruments().some((i) => i.symbol === symbol)) return;
      await gateway.follow({ symbol, currency: row.currency, primaryExchange: row.exchange });
    },
  };
}
export type Scanner = ReturnType<typeof createScanner>;
