import type { ParsedOrderRequest, TradeDecision, TradeReview, TradeSummary } from '../../../shared/schemas.ts';
import type { Trade } from './match-trades.ts';

type PlannedOrder = Pick<ParsedOrderRequest, 'decision' | 'stop' | 'target'>;

type DecisionSources = {
  orderOf: (orderRef: string) => PlannedOrder | undefined;
  reviewOf: (tradeId: string) => TradeReview | undefined;
  isTest?: (tradeId: string) => boolean;
};

function decisionOf(trade: Trade, { orderOf }: DecisionSources): TradeDecision | null {
  const planned = trade.orderRefs.map(orderOf).find((found) => found !== undefined);
  return planned ? { ...planned.decision, stop: planned.stop, target: planned.target } : null;
}

// A trade carries the decision of the first of its orders sent from the desk, none when placed elsewhere;
// its R measures the result against the risk taken to that decision's stop.
export function tradeSummaries(trades: readonly Trade[], sources: DecisionSources): TradeSummary[] {
  return trades.map((trade) => {
    const { orderRefs: _refs, execIds, entryFxToBase, ...rest } = trade;
    // Its first recorded fill: every trade has one, even one opened before the fills were recorded.
    const id = execIds[0]!;
    const decision = decisionOf(trade, sources);
    const risk =
      decision?.stop != null && rest.entryPrice !== null && entryFxToBase !== null
        ? Math.abs(rest.entryPrice - decision.stop) * rest.qty * entryFxToBase
        : 0;
    return {
      ...rest,
      id,
      r: rest.pnl !== null && risk > 0 ? rest.pnl / risk : null,
      decision,
      review: sources.reviewOf(id) ?? null,
      ...(sources.isTest?.(id) && { test: true as const }),
    };
  });
}
