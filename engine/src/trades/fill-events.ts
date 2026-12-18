import type { BrokerAccount, FillEvent, ParsedOrderRequest, PlanLevel } from '../../../shared/schemas.ts';
import type { BrokerExecution } from '../broker/gateway.ts';

// A fill is told as it happens: one older than this is the day's history read again after a restart, not news.
export const FRESH_FILL_MS = 10 * 60_000;

// The roles of the orders seen working, by id (IBKR's permId), kept for the session: a filled order has left the
// working list by the time its fill is read.
export function createRoleMemory() {
  const roles = new Map<string, PlanLevel>();
  return {
    remember: (account: BrokerAccount) => {
      for (const order of account.orders) roles.set(order.id, order.role);
    },
    roleOf: (id: string): PlanLevel | null => roles.get(id) ?? null,
  };
}

// What a fill did: the entry of a desk bracket when it trades the bracket's way, else its stop or its target, whichever
// the price is nearer; without a bracket, the role its order had while it worked; else unknown.
export function fillRole(fill: BrokerExecution, bracket: ParsedOrderRequest | undefined, remembered: PlanLevel | null): PlanLevel | null {
  if (!bracket) return remembered;
  if (fill.side === (bracket.side === 'LONG' ? 'BUY' : 'SELL')) return 'entry';
  return Math.abs(fill.price - bracket.stop) <= Math.abs(fill.price - bracket.target) ? 'stop' : 'target';
}

export const fillEvent = (fill: BrokerExecution, role: PlanLevel | null): FillEvent => ({
  at: fill.executedAt,
  symbol: fill.symbol,
  currency: fill.currency,
  action: fill.side,
  qty: fill.qty,
  price: fill.price,
  role,
});
