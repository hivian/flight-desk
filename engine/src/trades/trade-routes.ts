import type { FastifyInstance } from 'fastify';
import { API } from '../../../shared/api.ts';
import { t } from '../../../shared/i18n.ts';
import { CompanyQuery, TradeTagsInput, type TradeFill } from '../../../shared/schemas.ts';
import type { Desk } from '../desk.ts';
import { parsed } from '../http.ts';

// The trades rebuilt from the fills.
export function registerTradeRoutes(app: FastifyInstance, { trades, executions, tags, now }: Pick<Desk, 'trades' | 'executions' | 'tags' | 'now'>): void {
  app.get(API.trades, async () => trades());

  // The trader's tags on a trade: a setup when its decision names none, the mistakes once it closed. Answers the trade.
  app.patch<{ Params: { id: string } }>(`${API.trades}/:id`, async (request, reply) => {
    const body = parsed(TradeTagsInput, request.body, reply);
    if (!body) return reply;
    const trade = trades().find((each) => each.id === request.params.id);
    if (!trade) return reply.code(404).send({ error: t('Trade introuvable : {id}.', { id: request.params.id }) });
    if (body.setup !== undefined && trade.decision?.setup) return reply.code(409).send({ error: t('Ce trade garde le setup choisi dans le ticket.') });
    if (body.mistakes?.length && trade.closedAt === null) return reply.code(409).send({ error: t('Les erreurs se notent sur un trade clôturé.') });
    tags.set(trade.id, body, now());
    return trades().find((each) => each.id === trade.id);
  });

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
