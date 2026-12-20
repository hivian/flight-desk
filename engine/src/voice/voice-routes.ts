import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { API } from '../../../shared/api.ts';
import { msg, t } from '../../../shared/i18n.ts';
import { Period, Ticker } from '../../../shared/schemas.ts';
import type { BrokerGateway } from '../broker/gateway.ts';
import { parsed } from '../http.ts';
import type { DeskVoice } from './desk-voice.ts';
import type { WyomingAddress } from './wyoming.ts';
import { ask, chartContext, createConversations, speak, transcribe, type HermesVoice } from './voice.ts';

export type VoiceConfig = { stt: WyomingAddress; tts: WyomingAddress; hermes: HermesVoice | null; voice: string };

// What the page sends with the trader's words: the conversation, and the chart on screen.
const TurnQuery = z.object({
  session: z.string().min(8).max(64),
  symbol: Ticker,
  period: Period,
  from: z.coerce.number().int().positive().optional(),
  to: z.coerce.number().int().positive().optional(),
  indicators: z.string().max(500).default(''),
});
// A minute of speech at 16 kHz, 16 bits: a turn the trader ends by the key may hold his pauses to think.
export const MAX_SPEECH_BYTES = 60 * 16_000 * 2;
const VOICE_OFF = msg('La voix est coupée : HERMES_API_KEY manque dans le .env du poste.');
const EARS_DOWN = msg('La reconnaissance vocale ne répond pas : {error}');
const HERMES_SILENT = msg('Hermes ne répond pas de vive voix : {error}');

// One turn of the conversation: the trader's words (PCM, 16 bits mono at 16 kHz) in, Hermes' voice out as it is made
// (PCM, 16 bits mono, at the rate of the `x-audio-rate` header). Nothing heard, or nothing answered: 204.
export function registerVoiceRoutes(app: FastifyInstance, { voice, gateway, now, deskVoice = null }: { voice: VoiceConfig | null; gateway: BrokerGateway; now: () => number; deskVoice?: DeskVoice | null }): void {
  const conversations = createConversations(now);
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: MAX_SPEECH_BYTES }, (_request, body, done) => done(null, body));

  app.post(API.voiceTurn, async (request, reply) => {
    const query = parsed(TurnQuery, request.query, reply);
    if (!query) return reply;
    if (!voice?.hermes) return reply.code(503).send({ error: t(VOICE_OFF) });
    const hermes = voice.hermes;
    if (!Buffer.isBuffer(request.body) || request.body.length === 0) return reply.code(204).send();
    // The page closing the bar, or the trader talking again, cuts the turn wherever it is.
    const cut = new AbortController();
    reply.raw.on('close', () => !reply.raw.writableFinished && cut.abort());

    const failed = (what: string, failure: unknown) => {
      request.log.warn({ err: failure }, `voix : ${what}`);
      return cut.signal.aborted ? reply : reply.code(502).send({ error: t(what === 'oreille' ? EARS_DOWN : HERMES_SILENT, { error: failure instanceof Error ? failure.message : String(failure) }) });
    };
    let said: string;
    try {
      said = await transcribe(voice.stt, request.body, cut.signal);
    } catch (failure) {
      return failed('oreille', failure);
    }
    if (!said) return reply.code(204).send();
    // The words shown on the page as heard; what Hermes does on the desk until he has answered reaches that page.
    deskVoice?.begin(query.session, said);
    const bars = await gateway.bars(query.symbol, query.period).catch(() => []);
    const position = gateway.account().positions.find((p) => p.symbol === query.symbol) ?? null;
    const view = { symbol: query.symbol, period: query.period, from: query.from ?? null, to: query.to ?? null, indicators: query.indicators.split(',').map((s) => s.trim()).filter(Boolean) };
    const messages = conversations.messages(query.session, chartContext(view, bars, position), said);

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
      if (!started) return failed('réponse', failure);
      request.log.warn({ err: failure }, 'voix : réponse coupée');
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
