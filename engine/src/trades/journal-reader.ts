import { z } from 'zod';
import type { Currency, Side, TradeSummary } from '../../../shared/schemas.ts';
import { createCoachingStore } from '../coaching/coaching-store.ts';
import type { Db } from '../db/database.ts';
import { createDecisionStore } from '../trading/decision-store.ts';
import { testTrades } from './current-trades.ts';
import { createExecutionStore } from './execution-store.ts';
import { matchTrades } from './match-trades.ts';
import { tradeSummaries } from './trade-summaries.ts';
import { createTradeTagStore } from './trade-tags.ts';

// An account read with no broker session: its journal (the fills IBKR sent and the Flex statements, the desk's
// decisions) and the snapshot the live session keeps of what IBKR listed (positions, value), taken every minute while
// connected and once more as it closes. The fills alone cannot say what is held: a sale from before the recorded
// history, a stock renamed by IBKR, a corporate action leave them open for good. So the snapshot's positions tell
// what is open, as the broker's do on the live account; without a snapshot yet, the fills' guess is given as such.
export const LIVE_SNAPSHOT_KEY = 'account-snapshot:live';
export const AccountSnapshot = z.object({
  takenAt: z.number(),
  nav: z.number(),
  positions: z.array(z.object({ symbol: z.string(), currency: z.string(), qty: z.number(), avgCost: z.number() })),
});
export type AccountSnapshot = z.infer<typeof AccountSnapshot>;

export type JournalPosition = { symbol: string; currency: Currency; side: Side; qty: number; avgCost: number | null; openedAt: number | null; stop: number | null; target: number | null };
export type JournalReader = {
  trades: () => TradeSummary[];
  // The positions, confirmed by the last snapshot of the live session, or guessed from the fills alone without one.
  positions: () => { confirmed: boolean; snapshotAt: number | null; list: JournalPosition[] };
  // The account's value: the snapshot's, else the last Flex statement's day.
  lastValue: () => { at: number | string; nav: number } | null;
  close: () => void;
};

export function createJournalReader(db: Db, snapshotOf: () => unknown = () => undefined): JournalReader {
  const executions = createExecutionStore(db);
  const decisions = createDecisionStore(db);
  const coaching = createCoachingStore(db);
  const tests = new Set(testTrades(db).read() ?? []);
  const sources = { orderOf: (ref: string) => decisions.order(ref), reviewOf: (id: string) => coaching.review(id), isTest: (id: string) => tests.has(id), tagsOf: createTradeTagStore(db).of };
  const lastDay = db.prepare<[], { day: string; nav: number }>('SELECT day, nav FROM account_day ORDER BY day DESC LIMIT 1');
  const snapshot = () => {
    const parsed = AccountSnapshot.safeParse(snapshotOf());
    return parsed.success ? parsed.data : null;
  };
  const trades = () => {
    const taken = snapshot();
    const held = taken ? Object.fromEntries(taken.positions.map((p) => [p.symbol, p.qty])) : null;
    return tradeSummaries(matchTrades(executions.all(), held), sources).toSorted((a, b) => b.openedAt - a.openedAt);
  };
  const fromTrade = (trade: TradeSummary): JournalPosition => ({ symbol: trade.symbol, currency: trade.currency, side: trade.side, qty: trade.qty, avgCost: trade.entryPrice, openedAt: trade.openedAt, stop: trade.decision?.stop ?? null, target: trade.decision?.target ?? null });
  return {
    trades,
    positions: () => {
      const taken = snapshot();
      const open = trades().filter((trade) => trade.closedAt === null);
      if (!taken) return { confirmed: false, snapshotAt: null, list: open.map(fromTrade) };
      // IBKR's list, each with what the desk's open trade on it knows: when it was opened, its stop and its target.
      const list = taken.positions.map((position) => {
        const trade = open.find((t) => t.symbol === position.symbol);
        return { ...(trade ? fromTrade(trade) : { openedAt: null, stop: null, target: null }), symbol: position.symbol, currency: position.currency as Currency, side: position.qty < 0 ? ('SHORT' as const) : ('LONG' as const), qty: Math.abs(position.qty), avgCost: position.avgCost };
      });
      return { confirmed: true, snapshotAt: taken.takenAt, list };
    },
    lastValue: () => {
      const taken = snapshot();
      if (taken) return { at: taken.takenAt, nav: taken.nav };
      const day = lastDay.get();
      return day ? { at: day.day, nav: day.nav } : null;
    },
    close: () => db.close(),
  };
}
