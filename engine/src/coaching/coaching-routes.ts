import type { FastifyInstance } from 'fastify';
import { RULE_STATUS_COPY } from '../../../shared/copy.ts';
import { JournalSeen, RuleDecision, RuleInput } from '../../../shared/schemas.ts';
import { API, STREAM_EVENT } from '../../../shared/api.ts';
import type { Desk } from '../desk.ts';
import { createPushFeed, parsed, type LiveFeed } from '../http.ts';
import { t } from '../../../shared/i18n.ts';

const NOTES_SHOWN = 50;

type CoachingDeps = Pick<Desk, 'coaching' | 'rules' | 'now'>;

// Hermes' notes and the rules of process. The feed returned tells every page how far the journal is read, so the
// computer and the phone count the same notes unread.
export function registerCoachingRoutes(app: FastifyInstance, { coaching, rules, now }: CoachingDeps): LiveFeed {
  const readFeed = createPushFeed();
  app.get(API.coaching, async () => coaching.notes(NOTES_SHOWN));
  app.get(API.journalRead, async () => coaching.read());
  app.put(API.journalRead, async (request, reply) => {
    const body = parsed(JournalSeen, request.body, reply);
    if (!body) return reply;
    const read = coaching.see(body.seen);
    readFeed.push(STREAM_EVENT.journalRead, read);
    return read;
  });

  // The rules of process: the trader writes their own, adopts or rejects Hermes' proposals, retires an adopted one.
  app.get(API.rules, async () => rules.all());
  app.post(API.rules, async (request, reply) => {
    const body = parsed(RuleInput, request.body, reply);
    if (!body) return reply;
    rules.add(body.text, now());
    return reply.code(201).send(rules.all());
  });
  app.patch<{ Params: { id: string } }>(`${API.rules}/:id`, async (request, reply) => {
    const body = parsed(RuleDecision, request.body, reply);
    if (!body) return reply;
    const result = rules.decide(request.params.id, body.status, now());
    if (result.kind === 'missing') return reply.code(404).send({ error: t('Règle introuvable.') });
    if (result.kind === 'refused') return reply.code(409).send({ error: t('Une règle {status} ne peut plus changer ainsi.', { status: RULE_STATUS_COPY[result.from] }) });
    return rules.all();
  });
  return readFeed.feed;
}
