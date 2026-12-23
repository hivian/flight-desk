import type { FastifyInstance, FastifyReply } from 'fastify';
import { messageOf } from '../../../shared/errors.ts';
import { FollowRequest, ScanFollow, ScanQuery, SectionTitle, SymbolQuery, WatchlistName, WatchlistOrder, type ApiErrorBody, type WatchlistsState } from '../../../shared/schemas.ts';
import { API, STREAM_EVENT } from '../../../shared/api.ts';
import type { BrokerGateway } from '../broker/gateway.ts';
import type { QuoteFeed } from '../broker/quote-feed.ts';
import type { Scanner } from '../broker/scanner.ts';
import { BEHIND_FAILED, parsed, type LiveFeed } from '../http.ts';
import { listingConflict, releaseIfUnused } from './following.ts';
import type { PriceAlertStore } from '../monitor/price-alerts.ts';
import type { WatchlistStore } from './watchlists-store.ts';
import { t } from '../../../shared/i18n.ts';

// The search of stocks at the broker and its scanner, the named lists and their quotes.
// The lists and their routes; returns the quotes' feed, every quote at once then those changed, for the page's live stream.
export function registerWatchlistRoutes(app: FastifyInstance, { gateway, watchlists, priceAlerts, quotes, scanner }: { gateway: BrokerGateway; watchlists: WatchlistStore; priceAlerts: PriceAlertStore; quotes: QuoteFeed; scanner: Scanner }): LiveFeed {
  const state = (): WatchlistsState => ({ watchlists: watchlists.all(), instruments: gateway.instruments() });
  const missingList = (reply: FastifyReply) => reply.code(404).send({ error: t('Liste introuvable.') } satisfies ApiErrorBody);
  const missingSection = (reply: FastifyReply) => reply.code(404).send({ error: t('Section introuvable.') } satisfies ApiErrorBody);
  const release = (symbol: string) => releaseIfUnused(gateway, (s) => watchlists.listed(s) || priceAlerts.waitingOn(s), symbol);

  app.get(API.symbols, async (request, reply) => {
    const query = parsed(SymbolQuery, request.query, reply);
    if (!query) return reply;
    try {
      return await gateway.searchSymbols(query.q);
    } catch (failure) {
      request.log.warn(failure);
      return reply.code(503).send({ error: t('Recherche impossible : {error}', { error: messageOf(failure) }) });
    }
  });

  app.get(API.scanner, async (request, reply) => {
    const query = parsed(ScanQuery, request.query, reply);
    if (!query) return reply;
    try {
      return await scanner.run(query.scan, query.market);
    } catch (failure) {
      request.log.warn(failure);
      return reply.code(503).send({ error: messageOf(failure) });
    }
  });

  // A stock a scan found, followed for its chart without joining a list.
  app.post(`${API.scanner}/follow`, async (request, reply) => {
    const body = parsed(ScanFollow, request.body, reply);
    if (!body) return reply;
    try {
      await scanner.follow(body.symbol);
    } catch (failure) {
      request.log.warn(failure);
      return reply.code(BEHIND_FAILED).send({ error: messageOf(failure) });
    }
    if (!gateway.instruments().some((i) => i.symbol === body.symbol)) return reply.code(404).send({ error: t('{symbol} n’est dans aucun scan récent : relance le scan.', { symbol: body.symbol }) });
    return state();
  });

  app.get(API.watchlists, async () => state());

  app.post(API.watchlists, async (request, reply) => {
    const body = parsed(WatchlistName, request.body, reply);
    if (!body) return reply;
    watchlists.create(body.name);
    return reply.code(201).send(state());
  });

  app.patch<{ Params: { id: string } }>(`${API.watchlists}/:id`, async (request, reply) => {
    const body = parsed(WatchlistName, request.body, reply);
    if (!body) return reply;
    if (!watchlists.has(request.params.id)) return missingList(reply);
    watchlists.rename(request.params.id, body.name);
    return state();
  });

  app.delete<{ Params: { id: string } }>(`${API.watchlists}/:id`, async (request, reply) => {
    const lists = watchlists.all();
    const list = lists.find((l) => l.id === request.params.id);
    if (!list) return missingList(reply);
    if (lists.length === 1) return reply.code(409).send({ error: t('Garde au moins une watchlist.') });
    watchlists.remove(list.id);
    for (const symbol of list.symbols) release(symbol);
    return state();
  });

  // Adds a stock to a list, following it at the broker first when needed.
  app.post<{ Params: { id: string } }>(`${API.watchlists}/:id/items`, async (request, reply) => {
    const body = parsed(FollowRequest, request.body, reply);
    if (!body) return reply;
    if (!watchlists.has(request.params.id)) return missingList(reply);
    const { symbol, currency, exchange } = body;
    const known = gateway.instruments().find((i) => i.symbol === symbol);
    const conflict = listingConflict(known, exchange);
    if (conflict) return reply.code(409).send({ error: conflict });
    const item = { symbol, currency, primaryExchange: exchange };
    if (!known) {
      try {
        await gateway.follow(item);
      } catch (failure) {
        request.log.warn(failure);
        return reply.code(BEHIND_FAILED).send({ error: messageOf(failure) });
      }
    }
    watchlists.add(request.params.id, { ...item, currency: known?.currency ?? currency });
    return reply.code(201).send(state());
  });

  app.delete<{ Params: { id: string; symbol: string } }>(`${API.watchlists}/:id/items/:symbol`, async (request, reply) => {
    if (!watchlists.has(request.params.id)) return missingList(reply);
    watchlists.removeEntry(request.params.id, request.params.symbol);
    release(request.params.symbol);
    return state();
  });

  app.put<{ Params: { id: string } }>(`${API.watchlists}/:id/items`, async (request, reply) => {
    const body = parsed(WatchlistOrder, request.body, reply);
    if (!body) return reply;
    const outcome = watchlists.reorder(request.params.id, body.rows);
    if (outcome === 'missing') return missingList(reply);
    if (outcome === 'changed') return reply.code(409).send({ error: t('La watchlist a changé entre-temps : recharge la page.') });
    return state();
  });

  app.post<{ Params: { id: string } }>(`${API.watchlists}/:id/sections`, async (request, reply) => {
    const body = parsed(SectionTitle, request.body, reply);
    if (!body) return reply;
    if (!watchlists.has(request.params.id)) return missingList(reply);
    watchlists.addSection(request.params.id, body.title);
    return reply.code(201).send(state());
  });

  app.patch<{ Params: { id: string; section: string } }>(`${API.watchlists}/:id/sections/:section`, async (request, reply) => {
    const body = parsed(SectionTitle, request.body, reply);
    if (!body) return reply;
    if (!watchlists.renameSection(request.params.id, request.params.section, body.title)) return missingSection(reply);
    return state();
  });

  // The stocks under it stay in the list, under the section before.
  app.delete<{ Params: { id: string; section: string } }>(`${API.watchlists}/:id/sections/:section`, async (request, reply) => {
    if (!watchlists.removeSection(request.params.id, request.params.section)) return missingSection(reply);
    return state();
  });

  return (send) => {
    send(STREAM_EVENT.quotes, quotes.all());
    return quotes.watch((changed) => send(STREAM_EVENT.quotes, changed));
  };
}
