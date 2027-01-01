import { isLimitKind, type Check, type ParsedOrderRequest, type PlanLevel, type TradingMode } from '../../../shared/schemas.ts';
import type { Db } from '../db/database.ts';

type DecisionRecord = {
  clientOrderId: string;
  request: string;
  checks: Check[];
  // Kept with each decision although each account has its own database: real money or not, whatever file it is read
  // from. `paper` for the Simulation too, whose orders say `sim` in their request.
  mode: TradingMode;
  submittedAt: number;
};

const OUTCOME = { placed: 'placed', failed: 'failed' } as const;

export type OrderChange = {
  orderId: string;
  symbol: string;
  role: PlanLevel;
  change: 'cancel' | 'price' | 'qty' | 'outside_rth_on' | 'outside_rth_off';
  // Null for an order at the market, which has none.
  priceBefore: number | null;
  priceAfter: number | null;
  // Of a change of quantity only.
  qtyBefore: number | null;
  qtyAfter: number | null;
  // Null when the broker confirmed the change.
  error: string | null;
  at: number;
};

export const canonicalOrder = ({ clientOrderId: _id, ...order }: ParsedOrderRequest) =>
  JSON.stringify({ ...order, acknowledgedBreaches: order.acknowledgedBreaches.toSorted() });

export type DecisionStore = ReturnType<typeof createDecisionStore>;

// The checks kept with an order, those of limits since removed left out.
const checksOf = (json: string): Check[] => (JSON.parse(json) as Check[]).filter((check) => isLimitKind(check.kind));

export function createDecisionStore(db: Db) {
  const insertDecision = db.prepare(
    `INSERT INTO trade_decision (client_order_id, mode, request_json, checks_json, submitted_at)
     VALUES (@clientOrderId, @mode, @request, @checksJson, @submittedAt)`,
  );
  const selectDecision = db.prepare<[string], { request: string; checksJson: string; submittedAt: number }>(
    'SELECT request_json AS request, checks_json AS checksJson, submitted_at AS submittedAt FROM trade_decision WHERE client_order_id = ?',
  );
  const countSince = db.prepare<[number], { count: number }>(
    'SELECT count(*) AS count FROM trade_decision WHERE submitted_at >= ?',
  );
  const insertOutcome = db.prepare(
    'INSERT INTO order_outcome (client_order_id, status, broker_order_id, error, at) VALUES (?, ?, ?, ?, ?)',
  );
  const insertChange = db.prepare(
    `INSERT INTO order_change (order_id, symbol, role, change, price_before, price_after, qty_before, qty_after, error, at)
     VALUES (@orderId, @symbol, @role, @change, @priceBefore, @priceAfter, @qtyBefore, @qtyAfter, @error, @at)`,
  );
  const selectOrdersSince = db.prepare<[number], { submittedAt: number; checksJson: string }>(
    'SELECT submitted_at AS submittedAt, checks_json AS checksJson FROM trade_decision WHERE submitted_at >= ? ORDER BY submitted_at',
  );
  const selectChangesSince = db.prepare<[number], { role: string; change: OrderChange['change']; at: number; error: string | null }>(
    'SELECT role, change, at, error FROM order_change WHERE at >= ? ORDER BY at',
  );
  const selectPlaced = db.prepare<[string, string], { brokerOrderId: string }>(
    'SELECT broker_order_id AS brokerOrderId FROM order_outcome WHERE client_order_id = ? AND status = ? ORDER BY id LIMIT 1',
  );

  return {
    // The order as it was sent, decision included.
    order(clientOrderId: string): ParsedOrderRequest | undefined {
      const row = selectDecision.get(clientOrderId);
      return row && { clientOrderId, ...JSON.parse(row.request) };
    },
    find(clientOrderId: string): Pick<DecisionRecord, 'request' | 'checks' | 'submittedAt'> | undefined {
      const row = selectDecision.get(clientOrderId);
      return row && { request: row.request, checks: checksOf(row.checksJson), submittedAt: row.submittedAt };
    },
    insert({ checks, ...record }: DecisionRecord): void {
      insertDecision.run({ ...record, checksJson: JSON.stringify(checks) });
    },
    submittedSince(since: number): number {
      return countSince.get(since)?.count ?? 0;
    },
    // The orders sent and the changes made since a time, for the observation's report.
    ordersSince: (since: number): { submittedAt: number; checks: Check[] }[] =>
      selectOrdersSince.all(since).map(({ submittedAt, checksJson }) => ({ submittedAt, checks: checksOf(checksJson) })),
    changesSince: (since: number) => selectChangesSince.all(since),
    recordPlaced(clientOrderId: string, brokerOrderId: string, at: number): void {
      insertOutcome.run(clientOrderId, OUTCOME.placed, brokerOrderId, null, at);
    },
    recordFailed(clientOrderId: string, error: string, at: number): void {
      insertOutcome.run(clientOrderId, OUTCOME.failed, null, error, at);
    },
    recordChange(change: OrderChange): void {
      insertChange.run(change);
    },
    placedBrokerOrderId(clientOrderId: string): string | undefined {
      return selectPlaced.get(clientOrderId, OUTCOME.placed)?.brokerOrderId;
    },
  };
}
