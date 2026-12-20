import type { FastifyInstance, FastifyReply } from 'fastify';
import { API } from '../../../shared/api.ts';
import { PriceAlertChange, PriceAlertInput } from '../../../shared/schemas.ts';
import type { BrokerGateway } from '../broker/gateway.ts';
import { parsed } from '../http.ts';
import type { PriceAlertStore } from './price-alerts.ts';
import { t } from '../../../shared/i18n.ts';

// The price alerts waiting, posed, changed (moved, noted, set on a touch or a close) and removed from the chart.
export function registerPriceAlertRoutes(app: FastifyInstance, { priceAlerts, gateway, now }: { priceAlerts: PriceAlertStore; gateway: BrokerGateway; now: () => number }): void {
  const gone = (reply: FastifyReply) => reply.code(404).send({ error: t('Alerte introuvable ou déjà déclenchée.') });

  app.get(API.priceAlerts, async () => priceAlerts.waiting());

  app.post(API.priceAlerts, async (request, reply) => {
    const body = parsed(PriceAlertInput, request.body, reply);
    if (!body) return reply;
    // A stock followed only: its quotes are what triggers the alert.
    const stock = gateway.instruments().find((i) => i.symbol === body.symbol);
    if (!stock) return reply.code(409).send({ error: t("{symbol} n'est pas suivie : ajoute-la à une watchlist.", { symbol: body.symbol }) });
    const stockItem = { symbol: stock.symbol, currency: stock.currency, primaryExchange: stock.exchange };
    return reply.code(201).send(priceAlerts.add(stockItem, body.price, body.lastPrice, now(), body.closeUnit ?? null));
  });

  app.patch<{ Params: { id: string } }>(`${API.priceAlerts}/:id`, async (request, reply) => {
    const body = parsed(PriceAlertChange, request.body, reply);
    if (!body) return reply;
    return priceAlerts.change(request.params.id, body.price, body.lastPrice, now(), body) ? reply.code(204).send() : gone(reply);
  });

  app.delete<{ Params: { id: string } }>(`${API.priceAlerts}/:id`, async (request, reply) =>
    priceAlerts.remove(request.params.id) ? reply.code(204).send() : gone(reply),
  );
}
