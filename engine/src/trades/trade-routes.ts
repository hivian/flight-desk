import type { FastifyInstance } from 'fastify';
import { API } from '../../../shared/api.ts';
import { CompanyQuery, type TradeFill } from '../../../shared/schemas.ts';
import type { Desk } from '../desk.ts';
import { parsed } from '../http.ts';

// The trades rebuilt from the fills.
export function registerTradeRoutes(app: FastifyInstance, { trades, executions }: Pick<Desk, 'trades' | 'executions'>): void {
  app.get(API.trades, async () => trades());

  // A stock's orders, for its chart, held or not: each at its execution price, the average of its fills (IBKR splits an
  // order among several), from its first fill.
  app.get(API.tradeFills, async (request, reply) => {
    const query = parsed(CompanyQuery, request.query, reply);
    if (!query) return reply;
    const orders = new Map<string, TradeFill & { cost: number }>();
    for (const fill of executions.all()) {
      if (fill.symbol !== query.symbol) continue;
      // A fill read from a Flex report may come without its order: it stands alone.
      const key = fill.permId ? `${fill.side}:${fill.permId}` : fill.execId;
      const order = orders.get(key) ?? { at: fill.executedAt, action: fill.side, qty: 0, price: 0, cost: 0 };
      order.qty += fill.qty;
      order.cost += fill.qty * fill.price;
      order.price = order.cost / order.qty;
      orders.set(key, order);
    }
    return [...orders.values()].map(({ cost: _cost, ...order }) => order);
  });
}
