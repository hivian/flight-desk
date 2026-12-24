import type { FastifyInstance } from 'fastify';
import { API } from '../../../shared/api.ts';
import { msg, setLanguage, t } from '../../../shared/i18n.ts';
import { LanguageSchema, PrefKey } from '../../../shared/schemas.ts';
import { parsed } from '../http.ts';
import { LANGUAGE_PREF, type PrefStore } from './pref-store.ts';

// A preference's JSON at most: the chart's settings with their templates stay far under.
const BODY_LIMIT = 512 * 1024;
const NONE = msg('Aucune préférence sous ce nom.');
const STALE = msg('Réglage changé entre-temps sur un autre appareil : la page se met à jour.');
// The copy's tag, from when it was written: the page reads it with the copy and sends it back with its write.
const tagOf = (at: number | undefined) => `"${at ?? 0}"`;

// The page's preferences, read and replaced whole by key.
export function registerPrefRoutes(app: FastifyInstance, { prefs, now }: { prefs: PrefStore; now: () => number }): void {
  app.get<{ Params: { key: string } }>(`${API.prefs}/:key`, async (request, reply) => {
    const key = parsed(PrefKey, request.params.key, reply);
    if (key === null) return reply;
    const value = prefs.get(key);
    // Sent as JSON whatever its shape: a bare string (the language) would go as text otherwise.
    return value === undefined ? reply.code(404).send({ error: t(NONE) }) : reply.type('application/json').header('etag', tagOf(prefs.stamp(key))).send(JSON.stringify(value));
  });

  app.put<{ Params: { key: string } }>(`${API.prefs}/:key`, { bodyLimit: BODY_LIMIT }, async (request, reply) => {
    const key = parsed(PrefKey, request.params.key, reply);
    if (key === null) return reply;
    // Written over the copy the page read (its tag back as if-match): a write from another page since is refused, and
    // that page reads again rather than wiping it. Without a tag (a first write), taken as it comes. Cloudflare, in
    // front of the desk, compresses the copy read and marks its tag weak (W/"…"): the same tag still.
    const expected = request.headers['if-match']?.replace(/^W\//, '');
    const current = prefs.stamp(key);
    if (typeof expected === 'string' && current !== undefined && expected !== tagOf(current)) return reply.code(409).send({ error: t(STALE) });
    // The desk's language: the engine follows it too, for its refusals, its notices and its alerts.
    if (key === LANGUAGE_PREF) {
      const language = parsed(LanguageSchema, request.body, reply);
      if (language === null) return reply;
      setLanguage(language);
    }
    const at = now();
    prefs.set(key, request.body ?? null, at);
    return reply.code(204).header('etag', tagOf(at)).send();
  });
}
