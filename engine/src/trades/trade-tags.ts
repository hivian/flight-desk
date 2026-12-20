import type { Db } from '../db/database.ts';

export type TradeTags = { setup: string | null; mistakes: string[] };
export type TradeTagStore = ReturnType<typeof createTradeTagStore>;

// The trader's tags on each trade, by its opening fill: a setup set afterwards, the mistakes of a closed trade.
export function createTradeTagStore(db: Db) {
  const select = db.prepare<[string], { setup: string | null; mistakes: string }>('SELECT setup, mistakes FROM trade_tag WHERE trade_id = ?');
  const upsert = db.prepare(
    'INSERT INTO trade_tag (trade_id, setup, mistakes, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (trade_id) DO UPDATE SET setup = excluded.setup, mistakes = excluded.mistakes, updated_at = excluded.updated_at',
  );
  const of = (tradeId: string): TradeTags => {
    const row = select.get(tradeId);
    return { setup: row?.setup ?? null, mistakes: row ? (JSON.parse(row.mistakes) as string[]) : [] };
  };
  return {
    of,
    // What is given replaces what was; the rest is kept.
    set(tradeId: string, change: Partial<TradeTags>, at: number): void {
      const next = { ...of(tradeId), ...change };
      upsert.run(tradeId, next.setup, JSON.stringify(next.mistakes), at);
    },
  };
}
