import { z } from 'zod';
import type { TradeSummary } from '../../../shared/schemas.ts';
import type { BrokerGateway } from '../broker/gateway.ts';
import type { CoachingStore } from '../coaching/coaching-store.ts';
import type { Db } from '../db/database.ts';
import { deskSetting } from '../db/desk-setting.ts';
import type { DecisionStore } from '../trading/decision-store.ts';
import type { ExecutionStore } from './execution-store.ts';
import { matchTrades } from './match-trades.ts';
import { tradeSummaries } from './trade-summaries.ts';
import type { TradeTagStore } from './trade-tags.ts';

// Trades of the desk's own test suites on the paper account, by id: judged and counted as any other, shown as tests.
export const testTrades = (db: Db) => deskSetting(db, 'test_trades', z.array(z.string()));
export function markTestTrades(db: Db, ids: readonly string[]): void {
  const setting = testTrades(db);
  setting.write([...new Set([...(setting.read() ?? []), ...ids])]);
}

// Trades rebuilt from the recorded fills and the broker's current positions, newest first.
export function currentTrades(
  executions: ExecutionStore,
  gateway: BrokerGateway,
  store: DecisionStore,
  coaching: CoachingStore,
  tags: TradeTagStore,
  tests: ReadonlySet<string> = new Set(),
): TradeSummary[] {
  const { positions, positionsKnown } = gateway.account();
  // Positions IBKR has not listed yet explain nothing: the recorded fills alone tell what is open.
  const held = positionsKnown === false ? null : Object.fromEntries(positions.map((p) => [p.symbol, p.qty]));
  const sources = {
    orderOf: (ref: string) => store.order(ref),
    reviewOf: (id: string) => coaching.review(id),
    isTest: (id: string) => tests.has(id),
    tagsOf: tags.of,
  };
  return tradeSummaries(matchTrades(executions.all(), held), sources).toSorted((a, b) => b.openedAt - a.openedAt);
}

