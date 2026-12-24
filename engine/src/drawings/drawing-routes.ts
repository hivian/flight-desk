import type { FastifyInstance } from 'fastify';
import { Drawing, DrawingsQuery } from '../../../shared/schemas.ts';
import { API } from '../../../shared/api.ts';
import { INVALID_REQUEST, parsed } from '../http.ts';
import type { createDrawingStore } from './drawing-store.ts';

// The chart's drawings, kept by stock: they come back after a reload and on the phone.
export function registerDrawingRoutes(app: FastifyInstance, { drawings, now }: { drawings: ReturnType<typeof createDrawingStore>; now: () => number }): void {
  app.get(API.drawings, async (request, reply) => {
    const query = parsed(DrawingsQuery, request.query, reply);
    if (!query) return reply;
    return drawings.forSymbol(query.symbol);
  });

  app.put<{ Params: { id: string } }>(`${API.drawings}/:id`, async (request, reply) => {
    const body = parsed(Drawing, request.body, reply);
    if (!body) return reply;
    if (body.id !== request.params.id) return reply.code(400).send({ error: INVALID_REQUEST });
    drawings.save(body, now());
    return reply.code(204).send();
  });

  // What Hermes drew of himself, waiting: shown.
  app.post(API.drawingsShown, async (request, reply) => {
    const body = parsed(DrawingsQuery, request.body, reply);
    if (!body) return reply;
    drawings.showWaiting(body.symbol);
    return reply.code(204).send();
  });

  app.delete<{ Params: { id: string } }>(`${API.drawings}/:id`, async (request, reply) => {
    drawings.remove(request.params.id);
    return reply.code(204).send();
  });

  app.delete(API.drawings, async (request, reply) => {
    const query = parsed(DrawingsQuery, request.query, reply);
    if (!query) return reply;
    drawings.clear(query.symbol);
    return reply.code(204).send();
  });
}
