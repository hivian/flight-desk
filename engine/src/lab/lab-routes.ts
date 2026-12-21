import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { API } from '../../../shared/api.ts';
import { t } from '../../../shared/i18n.ts';
import { HarvestRequest, LAB_NOTE_KINDS, LabProposalChange, LabRunChange, LabRunInput, type LabSymbol } from '../../../shared/lab.ts';
import { LAB_UNIVERSE } from '../../../shared/lab-universe.ts';
import type { BrokerGateway } from '../broker/gateway.ts';
import { parsed } from '../http.ts';
import { LAB_BARS_SHOWN } from '../../../shared/lab.ts';
import { DEFAULT_TICK, rebased } from '../../../shared/risk.ts';
import { Ticker } from '../../../shared/schemas.ts';
import type { Lab } from './lab.ts';


type Deps = { lab: Lab; gateway: Pick<BrokerGateway, 'account'> };

const DEFAULT_BARS = LAB_BARS_SHOWN;
const MAX_BARS = 3000;
const DEFAULT_LIST = 50;
const MAX_LIST = 500;
// `from`: the bars from that time to `to`, never past the clock (a trade's chart); else the last `count` up to the clock.
const BarsQuery = z.object({ symbol: Ticker, count: z.coerce.number().int().min(1).max(MAX_BARS).default(DEFAULT_BARS), from: z.coerce.number().int().optional(), to: z.coerce.number().int().optional() });
// `bracket`: the drawings tied to that trade, whatever their stock.
const DrawingsQuery = z.union([z.object({ symbol: Ticker }), z.object({ bracket: z.string().min(1) })]);
const ListQuery = z.object({ limit: z.coerce.number().int().min(1).max(MAX_LIST).default(DEFAULT_LIST) });
// `kind=review,lesson`: the notes of those kinds only.
const NotesQuery = ListQuery.extend({ kind: z.preprocess((value) => (typeof value === 'string' ? value.split(',') : value), z.array(z.enum(LAB_NOTE_KINDS)).min(1)).optional() });
const RUN_MISSING = () => ({ error: t('Run introuvable.') });

// The lab as the page reads it: the runs and their state, the bars up to each clock, the harvest. Nothing here places
// an order: Hermes places its own through the MCP tools, the page only watches.
export function registerLabRoutes(app: FastifyInstance, { lab, gateway }: Deps): void {
  const { store, player, harvester } = lab;
  const runs = `${API.lab}/runs`;
  const one = `${runs}/:id`;
  type Params = { Params: { id: string } };

  app.get(runs, async () => player.runs());

  app.post(runs, async (request, reply) => {
    const input = parsed(LabRunInput, request.body, reply);
    if (!input) return reply;
    try {
      return reply.code(201).send(player.createRun(input, rebased(gateway.account().fxToBase, 'EUR')));
    } catch (failure) {
      return reply.code(409).send({ error: failure instanceof Error ? failure.message : String(failure) });
    }
  });

  app.get<Params>(one, async (request, reply) => player.state(request.params.id) ?? reply.code(404).send(RUN_MISSING()));

  app.patch<Params>(one, async (request, reply) => {
    const change = parsed(LabRunChange, request.body, reply);
    if (!change) return reply;
    const run = store.runs.get(request.params.id);
    if (!run) return reply.code(404).send(RUN_MISSING());
    store.runs.update(run.id, { name: change.name, maxTurns: change.maxTurns, limits: change.limits ? { ...run.limits, limits: change.limits } : undefined });
    return player.run(run.id);
  });

  app.delete<Params>(one, async (request, reply) => {
    if (!store.runs.get(request.params.id)) return reply.code(404).send(RUN_MISSING());
    store.runs.remove(request.params.id);
    return reply.code(204).send();
  });

  for (const action of ['play', 'pause', 'step'] as const) {
    app.post<Params>(`${one}/${action}`, async (request, reply) => player[action](request.params.id) ?? reply.code(404).send(RUN_MISSING()));
  }

  app.get<Params>(`${one}/bars`, async (request, reply) => {
    const query = parsed(BarsQuery, request.query, reply);
    if (!query) return reply;
    const run = store.runs.get(request.params.id);
    if (!run) return reply.code(404).send(RUN_MISSING());
    // The bars of the run's own source, archived if the stocks were harvested again since: the ones it traded on.
    const bars = store.barsOf(run.barSource);
    if (query.from === undefined) return bars.upTo(query.symbol, run.clock, query.count);
    return bars.between(query.symbol, query.from, Math.min(query.to ?? run.clock, run.clock)).slice(-MAX_BARS);
  });

  app.get<Params>(`${one}/trades`, async (request, reply) => (store.runs.get(request.params.id) ? player.tradesInFull(request.params.id) : reply.code(404).send(RUN_MISSING())));
  // Where the strategy in force stands on the way to proof; null before Hermes wrote one.
  app.get<Params>(`${one}/proof`, async (request, reply) => (store.runs.get(request.params.id) ? player.proof(request.params.id) : reply.code(404).send(RUN_MISSING())));
  app.get<Params>(`${one}/equity`, async (request, reply) => (store.runs.get(request.params.id) ? store.equity.of(request.params.id) : reply.code(404).send(RUN_MISSING())));
  app.get<Params>(`${one}/strategy`, async (request, reply) => (store.runs.get(request.params.id) ? store.strategy.all(request.params.id) : reply.code(404).send(RUN_MISSING())));
  app.get<Params>(`${one}/orders`, async (request, reply) => (store.runs.get(request.params.id) ? store.orders.all(request.params.id) : reply.code(404).send(RUN_MISSING())));

  app.get<Params>(`${one}/backtests`, async (request, reply) => {
    const query = parsed(ListQuery, request.query, reply);
    if (!query) return reply;
    return store.runs.get(request.params.id) ? store.backtests.of(request.params.id, query.limit) : reply.code(404).send(RUN_MISSING());
  });

  app.get<Params>(`${one}/notes`, async (request, reply) => {
    const query = parsed(NotesQuery, request.query, reply);
    if (!query) return reply;
    return store.runs.get(request.params.id) ? store.notes.of(request.params.id, query.limit, query.kind) : reply.code(404).send(RUN_MISSING());
  });

  app.get<Params>(`${one}/turns`, async (request, reply) => {
    const query = parsed(ListQuery, request.query, reply);
    if (!query) return reply;
    return store.runs.get(request.params.id) ? store.turns.of(request.params.id, query.limit) : reply.code(404).send(RUN_MISSING());
  });

  app.get<Params>(`${one}/drawings`, async (request, reply) => {
    const query = parsed(DrawingsQuery, request.query, reply);
    if (!query) return reply;
    if (!store.runs.get(request.params.id)) return reply.code(404).send(RUN_MISSING());
    return 'bracket' in query ? store.drawings.ofBracket(request.params.id, query.bracket) : store.drawings.of(request.params.id, query.symbol);
  });

  // The universe with what is harvested of each stock; one not harvested yet shows no bars.
  app.get(`${API.lab}/symbols`, async (): Promise<LabSymbol[]> => {
    const kept = new Map(store.symbols.all().map((s) => [s.symbol, s]));
    return LAB_UNIVERSE.map(
      (item) => kept.get(item.symbol) ?? { symbol: item.symbol, name: item.name, currency: item.currency as LabSymbol['currency'], exchange: item.primaryExchange, minTick: DEFAULT_TICK, isin: null, bars: 0, from: null, to: null, harvestedAt: null, failed: null, source: 'ibkr', adjustment: 'split' },
    );
  });

  // Hermes' trade proposals for the paper account, newest first; the trader opens one in the ticket or dismisses it.
  app.get(`${API.lab}/proposals`, async (request, reply) => {
    const query = parsed(ListQuery, request.query, reply);
    if (!query) return reply;
    return store.proposals.all(query.limit);
  });
  app.patch<Params>(`${API.lab}/proposals/:id`, async (request, reply) => {
    const change = parsed(LabProposalChange, request.body, reply);
    if (!change) return reply;
    if (!store.proposals.setStatus(request.params.id, change.status)) return reply.code(404).send({ error: t('Proposition introuvable.') });
    return store.proposals.get(request.params.id);
  });

  app.get(`${API.lab}/harvest`, async () => harvester.status());
  // From Alpaca once its keys are set, whatever the account. Without them, from the broker, never on the live session
  // (the harvest follows contracts and asks IBKR for history, the paper gateway does that) nor on the Simulation, whose
  // prices are Alpaca's and stop with its keys. Harvesting again from Alpaca (`replace`) rewrites the bars the runs read: never while one plays.
  app.post(`${API.lab}/harvest`, async (request, reply) => {
    const body = parsed(HarvestRequest, request.body ?? {}, reply);
    if (!body) return reply;
    const status = harvester.status();
    if (body.replace && status.source !== 'alpaca') return reply.code(409).send({ error: t('Récolter à nouveau depuis Alpaca demande ses clés (Réglages › Données).') });
    if (body.replace && store.runs.all().some((run) => run.status === 'playing')) return reply.code(409).send({ error: t('Un run joue : mets-le en pause avant de remplacer les bougies qu’il lit.') });
    if (status.source !== 'alpaca' && gateway.account().mode === 'live') return reply.code(409).send({ error: t('La récolte se fait depuis le compte démo, jamais depuis le réel.') });
    if (status.source !== 'alpaca' && gateway.account().simulated) return reply.code(409).send({ error: t('Sans les clés d’Alpaca, la récolte se fait depuis le compte démo : pose-les dans Réglages › Données.') });
    return harvester.start(body);
  });
}
