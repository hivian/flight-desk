import { recordOf } from '../../../shared/analysis-record.ts';
import type { FastifyInstance } from 'fastify';
import { AnalysisRequest, DrawingsQuery, PageId } from '../../../shared/schemas.ts';
import { API } from '../../../shared/api.ts';
import { BEHIND_FAILED, parsed } from '../http.ts';
import type { createDrawingStore } from '../drawings/drawing-store.ts';
import { askHermes } from './ask-hermes.ts';
import type { AnalysisStore } from './analysis-store.ts';
import type { WrittenReply } from './written-reply.ts';
import { t } from '../../../shared/i18n.ts';
import type { RouteTarget } from '../settings/hermes-settings.ts';
import { RECENT_SCORED } from '../../../shared/analysis-record.ts';

export { ANALYSIS_ROUTE_MISSING, analysisMessage } from './ask-hermes.ts';

type Deps = {
  analyses: AnalysisStore;
  drawings: ReturnType<typeof createDrawingStore>;
  hermes: { analysisTarget: () => RouteTarget | null };
  now: () => number;
  fundamentalsReady?: () => boolean;
  writtenReply?: WrittenReply | null;
};

// `page`: the page the request comes from, which carries out what Hermes does on the desk as he answers a message.
const AnalysisPost = AnalysisRequest.extend({ page: PageId.optional() });

// The trader's requests of analyses: sent to Hermes' analysis route at once, answered later through the MCP tools.
export function registerAnalysisRoutes(app: FastifyInstance, { analyses, drawings, hermes, now, fundamentalsReady, writtenReply = null }: Deps): void {
  // Hermes' record: his swing calls against the market five and twenty sessions later and his plans, the last calls scored.
  app.get(`${API.analyses}/record`, async () => {
    const scored = analyses.scored();
    return { ...recordOf(scored), recent: scored.slice(0, RECENT_SCORED).map(({ id, symbol, period, bias, requestedAt, outcome }) => ({ id, symbol, period, bias, requestedAt, outcome })) };
  });

  app.get(API.analyses, async (request, reply) => {
    const query = parsed(DrawingsQuery, request.query, reply);
    if (!query) return reply;
    return analyses.forSymbol(query.symbol);
  });

  app.post(API.analyses, async (request, reply) => {
    const posted = parsed(AnalysisPost, request.body, reply);
    if (!posted) return reply;
    const { page, ...body } = posted;
    if (body.kind === 'chat' && body.question.trim() === '') return reply.code(400).send({ error: t('Écris un message avant de l’envoyer.') });
    // A message is answered by the Hermes of the desk's conversation, once his API is set; else by the analyst.
    if (body.kind === 'chat' && writtenReply) {
      const analysis = analyses.create(body, now());
      writtenReply(analysis, page).catch((failure: unknown) => request.log.error(failure, 'Réponse de Hermes non enregistrée'));
      return reply.code(201).send(analysis);
    }
    const asked = await askHermes({ analyses, hermes, now, fundamentalsReady }, body);
    if ('error' in asked) {
      if (asked.status === BEHIND_FAILED) request.log.warn(asked.error);
      return reply.code(asked.status).send({ error: asked.error });
    }
    return reply.code(201).send(asked.analysis);
  });

  // The conversation on a stock cleared, with the drawings Hermes left: the next question starts fresh on the trader's
  // own chart.
  app.delete(API.analyses, async (request, reply) => {
    const query = parsed(DrawingsQuery, request.query, reply);
    if (!query) return reply;
    for (const id of analyses.clear(query.symbol).flatMap((a) => a.drawingIds)) drawings.remove(id);
    return reply.code(204).send();
  });

  // The analysis and the drawings it left on the chart.
  app.delete<{ Params: { id: string } }>(`${API.analyses}/:id`, async (request, reply) => {
    const removed = analyses.remove(request.params.id);
    for (const id of removed?.drawingIds ?? []) drawings.remove(id);
    return reply.code(204).send();
  });
}
