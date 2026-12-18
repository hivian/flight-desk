import type { FastifyInstance } from 'fastify';
import { messageOf } from '../../../shared/errors.ts';
import { BarsQuery, CompanyQuery, FundamentalsQuery, isIsin, StreamQuery } from '../../../shared/schemas.ts';
import { API, STREAM_EVENT } from '../../../shared/api.ts';
import { NO_KEY, type FundamentalsStore } from '../fundamentals/fundamentals-store.ts';
import type { CompanyStore } from '../fundamentals/company.ts';
import type { FearGreedSource } from '../sentiment/fear-greed.ts';
import { parsed, type LiveFeed } from '../http.ts';
import type { BrokerGateway } from './gateway.ts';
import { msg, t } from '../../../shared/i18n.ts';

const NO_ISIN = msg('Fondamentaux indisponibles : le courtier ne donne pas d’ISIN pour cette valeur.');
const NO_CONTEXT = msg('Pas de contexte de marché pour cette valeur.');

// The followed stocks and their bars, from the broker: none when it gives none, the chart says why. Their fundamentals
// from the store, which asks Eulerpool at most once a week per stock; none without a key.
const NO_FEAR_GREED = msg('L’indice Fear & Greed crypto n’est pas servi ici.');

export function registerMarketRoutes(
  app: FastifyInstance,
  { gateway, fundamentals = null, company = null, fearGreed = null }: { gateway: BrokerGateway; fundamentals?: FundamentalsStore | null; company?: CompanyStore | null; fearGreed?: FearGreedSource | null },
): void {
  app.get(API.instruments, async () => gateway.instruments());

  app.get(API.company, async (request, reply) => {
    const query = parsed(CompanyQuery, request.query, reply);
    if (!query) return reply;
    if (!company?.configured) return reply.code(404).send({ error: t(NO_KEY) });
    const instrument = gateway.instruments().find((i) => i.symbol === query.symbol);
    if (!instrument?.isin || !isIsin(instrument.isin)) return reply.code(404).send({ error: t(NO_ISIN) });
    try {
      return await company.get(instrument.isin);
    } catch (failure) {
      request.log.warn(failure);
      return reply.code(503).send({ error: messageOf(failure) });
    }
  });

  app.get(API.marketContext, async (request, reply) => {
    const query = parsed(CompanyQuery, request.query, reply);
    if (!query) return reply;
    try {
      const instrument = gateway.instruments().find((i) => i.symbol === query.symbol);
      const found = company?.configured && instrument?.isin && isIsin(instrument.isin) ? await company.get(instrument.isin).catch(() => null) : null;
      const context = gateway.marketContext ? await gateway.marketContext(query.symbol, found) : null;
      return context ?? reply.code(404).send({ error: t(NO_CONTEXT) });
    } catch (failure) {
      request.log.warn(failure);
      return reply.code(503).send({ error: messageOf(failure) });
    }
  });

  app.get(API.fearGreed, async (request, reply) => {
    if (!fearGreed) return reply.code(404).send({ error: t(NO_FEAR_GREED) });
    try {
      return await fearGreed();
    } catch (failure) {
      request.log.warn(failure);
      return reply.code(503).send({ error: messageOf(failure) });
    }
  });

  app.get(API.fundamentals, async (request, reply) => {
    const query = parsed(FundamentalsQuery, request.query, reply);
    if (!query) return reply;
    if (!fundamentals?.configured) return reply.code(404).send({ error: t(NO_KEY) });
    const instrument = gateway.instruments().find((i) => i.symbol === query.symbol);
    if (!instrument?.isin || !isIsin(instrument.isin)) return reply.code(404).send({ error: t(NO_ISIN) });
    try {
      const found = await fundamentals.get(instrument.isin);
      return { ...found, chartPriced: found.currency === instrument.currency };
    } catch (failure) {
      request.log.warn(failure);
      return reply.code(503).send({ error: messageOf(failure) });
    }
  });

  app.get(API.bars, async (request, reply) => {
    const query = parsed(BarsQuery, request.query, reply);
    if (!query) return reply;
    try {
      return await gateway.bars(query.symbol, query.period, query.to, query.session);
    } catch (failure) {
      request.log.warn(failure);
      return reply.code(503).send({ error: messageOf(failure) });
    }
  });
}

// The bars of the chart on screen, for the page's live stream when its address names them (symbol and period).
export const barsLiveFeed =
  (gateway: Pick<BrokerGateway, 'onBar'>, query: unknown): LiveFeed | null => {
    const asked = StreamQuery.safeParse(query);
    return asked.success ? (send) => gateway.onBar(asked.data.symbol, asked.data.period, (bar) => send(STREAM_EVENT.bar, bar), asked.data.session) : null;
  };
