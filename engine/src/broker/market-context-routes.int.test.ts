import { describe, expect, it } from 'vitest';
import { API } from '../../../shared/api.ts';
import type { MarketContext } from '../../../shared/market-context.ts';
import { openDatabase } from '../db/database.ts';
import { createDesk } from '../desk.ts';
import { buildServer } from '../server.ts';
import { SIMULATED_NOW } from '../test-fixtures.ts';
import { FakeGateway } from '../testing/fake-gateway.ts';

const context: MarketContext = {
  symbol: 'AIR',
  at: SIMULATED_NOW,
  shortable: { level: 'easy', shares: 1_000_000 },
  impliedVolatility: { currentPct: 30, rankPct: 40, percentilePct: 55, lowPct: 20, highPct: 45, days: 250 },
  relativeStrength: [{ benchmark: 'SPX', sessions: 20, stockPct: 5, benchmarkPct: 2, differencePct: 3 }],
  regime: { vix: 15, spx: { last: 7000, ma50: 6900, ma200: 6500 } },
  impliedMove: [],
};

// A gateway with a market context for one stock: what the IBKR one gives.
class ContextGateway extends FakeGateway {
  marketContext = async (symbol: string) => (symbol === 'AIR' ? context : null);
}

describe('the market context route', () => {
  it('gives a followed stock its context, and nothing without one', async () => {
    const gateway = new ContextGateway({ now: () => SIMULATED_NOW, tickMs: 0 });
    const desk = createDesk(openDatabase(':memory:'), gateway, () => SIMULATED_NOW);
    const app = buildServer({ ...desk, allowedHosts: new Set(['localhost']), logger: false });
    const plain = buildServer({ ...createDesk(openDatabase(':memory:'), new FakeGateway({ now: () => SIMULATED_NOW, tickMs: 0 }), () => SIMULATED_NOW), allowedHosts: new Set(['localhost']), logger: false });
    try {
      expect((await app.inject(`${API.marketContext}?symbol=AIR`)).json()).toEqual(context);
      expect((await app.inject(`${API.marketContext}?symbol=TM`)).statusCode).toBe(404);
      expect((await plain.inject(`${API.marketContext}?symbol=AIR`)).statusCode).toBe(404);
    } finally {
      await app.close();
      await plain.close();
    }
  });
});
