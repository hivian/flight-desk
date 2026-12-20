import { describe, expect, it } from 'vitest';
import type { TradeSummary } from '../../../shared/schemas.ts';
import { observationReport } from './observation.ts';

const DAY = 24 * 3_600_000;
const START = Date.UTC(2026, 10, 2, 8);
const trade = (closedAt: number, pnl: number, r: number | null, decision: TradeSummary['decision'] = null): TradeSummary => ({
  id: `T${closedAt}`,
  symbol: 'AIR',
  currency: 'EUR',
  side: 'LONG',
  openedAt: closedAt - 3_600_000,
  closedAt,
  qty: 10,
  entryPrice: 150,
  exitPrice: 151,
  pnl,
  commissions: 2,
  r,
  decision,
  review: null,
  setup: null,
  mistakes: [],
});

describe('observation', () => {
  it('reports the limits broken, the risk per trade, the stops moved, the limits changed and the trades of the window only', () => {
    const window = { since: START, until: START + 30 * DAY };
    const risk = (measured: number) => ({ kind: 'TRADE_RISK_PCT' as const, measured, limit: 1, state: measured > 1 ? ('breached' as const) : ('ok' as const) });
    const report = observationReport(
      window,
      START + 4 * DAY + 1,
      [
        { submittedAt: START - DAY, checks: [risk(5)] },
        { submittedAt: START + 3_600_000, checks: [risk(0.5)] },
        { submittedAt: START + 2 * 3_600_000, checks: [risk(2.5)] },
        { submittedAt: START + DAY, checks: [risk(1.5)] },
      ],
      [
        { role: 'stop', change: 'price', at: START + DAY, error: null },
        { role: 'stop', change: 'cancel', at: START + DAY, error: 'refusé' },
        { role: 'target', change: 'price', at: START + DAY, error: null },
      ],
      [
        { kind: 'TRADE_RISK_PCT', value: 1.5, reason: 'Plus de marge après deux pertes', at: START + DAY },
        { kind: 'DAY_LOSS_PCT', value: 2, reason: 'Avant la fenêtre', at: START - DAY },
      ],
      [trade(START + DAY, 80, 1.6), trade(START + 2 * DAY, -120, -2.4), trade(START - 2 * DAY, 500, 5)],
    );
    expect(report).toMatchObject({
      day: 5,
      days: 30,
      orders: 3,
      ordersBreaching: 2,
      breaches: [{ kind: 'TRADE_RISK_PCT', orders: 2, worst: 2.5, limit: 1 }],
      riskPerTrade: { average: 1.5, max: 2.5 },
      busiestDay: 2,
      stopMoves: 1,
      stopCancels: 0,
      trades: { closed: 2, wins: 1, losses: 1, pnl: -40, worstR: -2.4 },
      undecided: 2,
      limitChanges: [{ kind: 'TRADE_RISK_PCT', value: 1.5, reason: 'Plus de marge après deux pertes', at: START + DAY }],
    });
    expect(report.trades.averageR).toBeCloseTo(-0.4);
  });
});
