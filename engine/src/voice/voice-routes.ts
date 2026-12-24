import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { API } from '../../../shared/api.ts';
import { t } from '../../../shared/text.ts';
import { ChartView, PageId, type VoiceStatus } from '../../../shared/schemas.ts';
import { messageOf } from '../../../shared/errors.ts';
import { BEHIND_FAILED, parsed } from '../http.ts';
import type { Screen } from '../mcp/analysis-tools.ts';
import type { DeskVoice } from './desk-voice.ts';
import { listens, type WyomingAddress } from './wyoming.ts';
import { ask, createConversations, screenContext, speak, transcribe, VIEW_BARS, type HermesVoice } from './voice.ts';

export type VoiceConfig = { stt: WyomingAddress; tts: WyomingAddress; hermes: HermesVoice | null; voice: string };

// What the page sends with the trader's words: the conversation, and the chart on screen as JSON (ChartView).
const VIEW_MAX = 4000;
const TurnQuery = z.object({
  session: PageId,
  view: z
    .string()
    .max(VIEW_MAX)
    .transform((text, context) => {
      try {
        return JSON.parse(text) as unknown;
      } catch {
        context.addIssue({ code: 'custom', message: 'JSON' });
        return z.NEVER;
      }
    })
    .pipe(ChartView),
});
// A minute of speech at 16 kHz, 16 bits: a turn the trader ends by the key may hold his pauses to think.
export const MAX_SPEECH_BYTES = 60 * 16_000 * 2;
const VOICE_OFF = "The voice is off: HERMES_API_KEY is missing from the desk's .env.";
const EARS_DOWN = 'Hermes cannot hear you: the speech recognition server does not answer.';
const HERMES_SILENT = 'Hermes does not answer aloud: {error}';

// One turn of the conversation: the trader's words (PCM, 16 bits mono at 16 kHz) in, Hermes' voice out as it is made
// (PCM, 16 bits mono, at the rate of the `x-audio-rate` header). Nothing heard, or nothing answered: 204.
export function registerVoiceRoutes(app: FastifyInstance, { voice, screen, record, now, deskVoice = null }: { voice: VoiceConfig | null; screen: (view: ChartView, maxRows?: number) => Promise<Screen>; record: (symbol: string) => string; now: () => number; deskVoice?: DeskVoice | null }): void {
  const conversations = createConversations(now);
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: MAX_SPEECH_BYTES }, (_request, body, done) => done(null, body));

  app.get(API.voice, async (): Promise<VoiceStatus> => ({ installed: !!voice?.hermes && (await Promise.all([listens(voice.stt), listens(voice.tts)])).every(Boolean) }));

  app.post(API.voiceTurn, async (request, reply) => {
    const query = parsed(TurnQuery, request.query, reply);
    if (!query) return reply;
    if (!voice?.hermes) return reply.code(503).send({ error: VOICE_OFF });
    const hermes = voice.hermes;
    if (!Buffer.isBuffer(request.body) || request.body.length === 0) return reply.code(204).send();
    // The page closing the bar, or the trader talking again, cuts the turn wherever it is.
    const cut = new AbortController();
    reply.raw.on('close', () => !reply.raw.writableFinished && cut.abort());

    const failed = (what: string, failure: unknown) => {
      request.log.warn({ err: failure }, `voice: ${what}`);
      return cut.signal.aborted ? reply : reply.code(BEHIND_FAILED).send({ error: what === 'ears' ? EARS_DOWN : t(HERMES_SILENT, { error: messageOf(failure) }) });
    };
    // The screen is read while the words are transcribed: the turn waits only for the slower of the two.
    const asked = performance.now();
    const shown = screen(query.view, VIEW_BARS).then((read) => {
      request.log.info({ screenMs: Math.round(performance.now() - asked) }, 'voice: screen read');
      return read;
    });
    // Left unawaited when nothing is heard.
    shown.catch(() => undefined);
    let said: string;
    try {
      said = await transcribe(voice.stt, request.body, cut.signal);
    } catch (failure) {
      return failed('ears', failure);
    }
    if (!said) return reply.code(204).send();
    // The words shown on the page as heard; what Hermes does on the desk until he has answered reaches that page.
    deskVoice?.begin(query.session, said, query.view);
    // Every part of the screen read or said unreadable: it never fails as a whole.
    const messages = conversations.messages(query.session, `${screenContext(await shown)}\n${record(query.view.symbol)}`, said);

    // The first sound sets the rate and starts the answer; until then a failure is still an HTTP error.
    let started = false;
    const onAudio = (pcm: Buffer, rate: number) => {
      if (!started) {
        started = true;
        reply.hijack();
        reply.raw.writeHead(200, { 'content-type': 'application/octet-stream', 'x-audio-rate': String(rate), 'cache-control': 'no-store' });
      }
      reply.raw.write(pcm);
    };
    let answer = '';
    try {
      answer = await speak(voice.tts, voice.voice, ask(hermes, messages, cut.signal), onAudio, cut.signal);
    } catch (failure) {
      if (!started) return failed('answer', failure);
      request.log.warn({ err: failure }, 'voice: answer cut off');
    } finally {
      // Cut off midway, the answer stays as far as it went, for the trader's next words to follow on from it.
      conversations.answered(query.session, cut.signal.aborted && answer ? `${answer} […]` : answer);
      deskVoice?.end(query.session);
    }
    if (!started) return cut.signal.aborted ? reply : reply.code(204).send();
    reply.raw.end();
    return reply;
  });
}
