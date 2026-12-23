import type { FastifyReply, FastifyRequest } from 'fastify';
import type { z } from 'zod';
import { BEAT_MS, STREAM_EVENT } from '../../shared/api.ts';
import { firstIssueMessage, type ApiErrorBody } from '../../shared/schemas.ts';
import { msg, t } from '../../shared/i18n.ts';

export const INVALID_REQUEST = msg('Requête invalide.');

// The desk answered, something behind it did not: the broker, Hermes, a mail server. Neither 502 nor 504, which Cloudflare
// answers with a page of its own: the trader would read a number in place of the reason.
export const BEHIND_FAILED = 503;

// A request's body or query read through its schema; a refused one is answered 400 with the first issue, and null comes
// back: the route then returns the reply as is.
export function parsed<T extends z.ZodType>(schema: T, value: unknown, reply: FastifyReply): z.output<T> | null {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  void reply.code(400).send({ error: firstIssueMessage(result.error, t(INVALID_REQUEST)) } satisfies ApiErrorBody);
  return null;
}

// What a page is sent while it watches a part of the desk: `send` it, and the returned function stops it.
export type LiveFeed = (send: (event: string, data: unknown) => void) => () => void;

// Events pushed to every page's live stream as they come: the fills read, the price alerts reached.
export function createPushFeed() {
  const senders = new Set<(event: string, data: unknown) => void>();
  const feed: LiveFeed = (send) => {
    senders.add(send);
    return () => senders.delete(send);
  };
  return {
    feed,
    push: (event: string, data: unknown) => {
      for (const send of senders) send(event, data);
    },
  };
}

// A stream of server-sent events, open until the page closes it, with a beat for the page to know it still lives.
export function streamEvents(request: FastifyRequest, reply: FastifyReply, subscribe: (send: (event: string, data: unknown) => void) => () => void) {
  reply.hijack();
  reply.raw.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  });
  const send = (event: string, data: unknown) => void reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const unsubscribe = subscribe(send);
  const beat = () => send(STREAM_EVENT.beat, null);
  beat();
  const beats = setInterval(beat, BEAT_MS);
  request.raw.on('close', () => {
    clearInterval(beats);
    unsubscribe();
  });
}

