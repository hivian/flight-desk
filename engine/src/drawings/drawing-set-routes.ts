import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { DrawingSetApply, DrawingSetInput, type Drawing } from '../../../shared/schemas.ts';
import { API } from '../../../shared/api.ts';
import { parsed } from '../http.ts';
import type { createDrawingSetStore } from './drawing-set-store.ts';
import type { createDrawingStore } from './drawing-store.ts';
import { t } from '../../../shared/i18n.ts';

// Where a drawing stands: its tool, its pane and its points, to the cent, whatever its look.
const placeOf = (drawing: Drawing) =>
  `${drawing.tool}|${drawing.pane ?? ''}|${drawing.points.map((p) => `${p.timestamp}:${Math.round(p.value * 100)}`).join(',')}`;

type Deps = { drawings: ReturnType<typeof createDrawingStore>; drawingSets: ReturnType<typeof createDrawingSetStore>; now: () => number };

// The trader's sets of drawings: a stock's drawings saved under a name, listed, applied again on a stock, removed.
export function registerDrawingSetRoutes(app: FastifyInstance, { drawings, drawingSets, now }: Deps): void {
  app.get(API.drawingSets, async () => drawingSets.list());

  // The stock's drawings as the engine holds them now, under the name given: none on the stock is a refusal.
  app.post(API.drawingSets, async (request, reply) => {
    const body = parsed(DrawingSetInput, request.body, reply);
    if (!body) return reply;
    const saved = drawings.forSymbol(body.symbol);
    if (saved.length === 0) return reply.code(409).send({ error: t('Aucun tracé sur {symbol} à enregistrer.', { symbol: body.symbol }) });
    return reply.code(201).send(drawingSets.save({ id: randomUUID(), name: body.name, symbol: body.symbol, lastPrice: body.lastPrice, drawings: saved }, now()));
  });

  // The set's drawings drawn again on the stock, as new drawings of their own: the prices scaled as asked (1 keeps
  // them), the dates as they were, all shown and unlocked. One the stock has already, the same tool at the same points,
  // is not drawn twice: a set applied again on its own stock would stack a copy of every drawing on the first, and a
  // wave's line hidden on one would stay on its copy.
  app.post<{ Params: { id: string } }>(`${API.drawingSets}/:id/apply`, async (request, reply) => {
    const body = parsed(DrawingSetApply, request.body, reply);
    if (!body) return reply;
    const found = drawingSets.drawingsOf(request.params.id);
    if (!found) return reply.code(404).send({ error: t('Ce jeu de tracés n’existe plus.') });
    const at = now();
    // One set at a time on a stock: the drawings the set before left go away, the trader's own stay. A drawing a set
    // left before the sets were marked is known by its place: the same tool at the same points as a drawing of a set
    // saved on this stock (the sets of a stock stay with it; a copy scaled from another stock was marked from the start).
    const removed = drawings.removeOfSets(body.symbol);
    const fromSets = new Set(drawingSets.list().filter((set) => set.symbol === body.symbol).flatMap((set) => drawingSets.drawingsOf(set.id)?.drawings.map(placeOf) ?? []));
    for (const drawing of drawings.forSymbol(body.symbol)) {
      if (!fromSets.has(placeOf(drawing))) continue;
      drawings.remove(drawing.id);
      removed.push(drawing.id);
    }
    const placed = new Set(drawings.forSymbol(body.symbol).map(placeOf));
    let count = 0;
    for (const { hidden: _hidden, locked: _locked, set: _set, ...drawing } of found.drawings) {
      // A drawing on an indicator's pane keeps its values: they are not prices.
      const points = drawing.pane ? drawing.points : drawing.points.map((point) => ({ ...point, value: point.value * body.scale }));
      const copy = { ...drawing, id: randomUUID(), symbol: body.symbol, points, set: found.set.id };
      if (placed.has(placeOf(copy))) continue;
      placed.add(placeOf(copy));
      drawings.save(copy, at);
      count++;
    }
    return { count, skipped: found.drawings.length - count, removed };
  });

  app.delete<{ Params: { id: string } }>(`${API.drawingSets}/:id`, async (request, reply) => {
    drawingSets.remove(request.params.id);
    return reply.code(204).send();
  });
}
