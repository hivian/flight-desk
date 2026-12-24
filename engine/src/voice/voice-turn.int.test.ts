import Fastify from 'fastify';
import { createServer as createHttpServer } from 'node:http';
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { API } from '../../../shared/api.ts';
import type { Screen } from '../mcp/analysis-tools.ts';
import { createDeskVoice } from './desk-voice.ts';
import { registerVoiceRoutes } from './voice-routes.ts';
import { encodeEvent, eventReader } from './wyoming.ts';

// A turn of the conversation from end to end: the words heard by a speech server, the chart and the words asked of
// Hermes, his answer spoken as he writes it. The two servers and Hermes are the test's, on this machine.
const closers: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});
const listening = async (server: Server) => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  closers.push(() => new Promise((resolve) => server.close(resolve)));
  return { host: '127.0.0.1', port: (server.address() as AddressInfo).port };
};
type Heard = { type: string; data: Record<string, unknown>; payload: Buffer | null };
const speechServer = (answer: (event: Heard, socket: Socket, heard: Heard[]) => void) => {
  const heard: Heard[] = [];
  const server = createServer((socket) => {
    const read = eventReader();
    socket.on('error', () => undefined);
    socket.on('data', (chunk: Buffer) => {
      for (const event of read(chunk)) {
        heard.push(event);
        answer(event, socket, heard);
      }
    });
  });
  return listening(server).then((address) => ({ address, heard }));
};

const RATE = 24_000;
const PCM = Buffer.from([1, 2, 3, 4]);
const unread = { available: false, reason: 'closed' };
const usMarket = { market: 'NYSE', timeZone: 'Europe/Paris', now: 'Thursday 2026-12-24 12:30', open: false, sessions: ['Thursday 2026-12-24 15:30 to 19:00 (early close)', 'Monday 2026-12-28 15:30 to 22:00'] };
const screen = { usMarket, symbol: 'AIR', period: '1D', session: 'regular', visible: null, bars: unread, indicators: unread, drawings: unread, position: unread, alerts: unread, news: unread } as unknown as Screen;

async function desk({ words = ['Where is the support?'], answer = ['The support ', 'is at 150.'], hermesStatus = 200, ears = true, on = true }: { words?: string[]; answer?: string[]; hermesStatus?: number; ears?: boolean; on?: boolean } = {}) {
  const left = [...words];
  const stt = await speechServer((event, socket) => {
    if (event.type !== 'audio-stop') return;
    if (ears) socket.write(encodeEvent('transcript', { text: ` ${left.shift() ?? ''} ` }));
    else socket.destroy();
  });
  // Says the text back at its end: one sound for each piece it was given.
  const tts = await speechServer((event, socket, heard) => {
    if (event.type !== 'synthesize-stop') return;
    const pieces = heard.splice(0).filter((e) => e.type === 'synthesize-chunk');
    if (pieces.length > 0) socket.write(encodeEvent('audio-start', { rate: RATE, width: 2, channels: 1 }));
    for (const _piece of pieces) socket.write(encodeEvent('audio-chunk', undefined, PCM));
    socket.write(encodeEvent('synthesize-stopped'));
  });
  const asked: { messages: { role: string; content: string }[]; key: string | undefined }[] = [];
  const hermes = createHttpServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => (body += chunk));
    request.on('end', () => {
      asked.push({ messages: JSON.parse(body).messages, key: request.headers.authorization });
      response.writeHead(hermesStatus, { 'content-type': 'text/event-stream' });
      // His tool progress first, an event without words; the stream cut in the middle of a line.
      const lines = [`event: tool\ndata: {"tool":"get_bars"}\n\n`, ...answer.map((content) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`), 'data: [DONE]\n\n'].join('');
      response.write(lines.slice(0, 70));
      setTimeout(() => response.end(lines.slice(70)), 5);
    });
  });
  const { port } = await listening(hermes);
  const told: unknown[] = [];
  const app = Fastify();
  closers.unshift(() => app.close());
  registerVoiceRoutes(app, {
    voice: { stt: stt.address, tts: tts.address, voice: 'charles', hermes: on ? { url: `http://127.0.0.1:${port}/v1`, key: 'the-key' } : null },
    screen: async () => screen,
    record: (symbol) => `His record, on ${symbol}`,
    now: Date.now,
    deskVoice: createDeskVoice((event) => told.push(event)),
  });
  const view = encodeURIComponent(JSON.stringify({ symbol: 'AIR', period: '1D' }));
  const turn = (sound = Buffer.alloc(3200), query = `session=page-0001&view=${view}`) =>
    app.inject({ method: 'POST', url: `${API.voiceTurn}?${query}`, headers: { 'content-type': 'application/octet-stream' }, payload: sound });
  return { turn, asked, told, stt };
}

describe('a turn of the spoken conversation', () => {
  it('hears the words, asks Hermes with the chart, and speaks his answer; the next turn carries on from it', async () => {
    const { turn, asked, told, stt } = await desk({ words: ['Where is the support?', 'And the resistance?'] });
    const answered = await turn();
    expect(answered.statusCode).toBe(200);
    expect(answered.headers['x-audio-rate']).toBe(String(RATE));
    expect(answered.rawPayload).toEqual(Buffer.concat([PCM, PCM]));
    // The sound sent whole, in the desk's language.
    expect(stt.heard.map((e) => e.type)).toEqual(['transcribe', 'audio-start', 'audio-chunk', 'audio-stop']);
    expect(stt.heard[0]!.data).toEqual({ language: 'en' });
    expect(stt.heard[2]!.payload).toHaveLength(3200);
    expect(asked[0]!.key).toBe('Bearer the-key');
    expect(asked[0]!.messages.map((m) => m.role)).toEqual(['system', 'user']);
    expect(asked[0]!.messages[0]!.content).toMatch(/AIR on 1D/);
    expect(asked[0]!.messages[0]!.content).toMatch(/His record, on AIR$/);
    // What he cannot see is said, for him not to make it up.
    expect(asked[0]!.messages[0]!.content).toMatch(/Bars: not available \(closed\)/);
    expect(told).toEqual(expect.arrayContaining([expect.objectContaining({ session: 'page-0001' })]));

    await turn();
    expect(asked[1]!.messages.slice(1)).toEqual([
      { role: 'user', content: 'Where is the support?' },
      { role: 'assistant', content: 'The support is at 150.' },
      { role: 'user', content: 'And the resistance?' },
    ]);
  });

  it('answers nothing when nothing was heard or said, and asks Hermes nothing for a silence', async () => {
    const silence = await desk({ words: [''] });
    expect((await silence.turn()).statusCode).toBe(204);
    expect((await silence.turn(Buffer.alloc(0))).statusCode).toBe(204);
    expect(silence.asked).toEqual([]);
    const mute = await desk({ answer: [] });
    expect((await mute.turn()).statusCode).toBe(204);
  });

  it('says which part failed: the ears, Hermes, or the voice not set; a view it cannot read is refused', async () => {
    const deaf = await (await desk({ ears: false })).turn();
    expect(deaf.statusCode).toBe(503);
    expect(deaf.json().error).toBe('Hermes cannot hear you: the speech recognition server does not answer.');
    const down = await desk({ words: ['Where is the support?', 'Do you hear me?'], hermesStatus: 500 });
    const refused = await down.turn();
    expect(refused.statusCode).toBe(503);
    expect(refused.json().error).toMatch(/Hermes does not answer aloud: Hermes answered 500/);
    // Asked again, the words Hermes never answered are not in the conversation.
    await down.turn();
    expect(down.asked[1]!.messages.slice(1)).toEqual([{ role: 'user', content: 'Do you hear me?' }]);
    const off = await desk({ on: false });
    expect((await off.turn()).statusCode).toBe(503);
    expect((await off.turn(Buffer.alloc(2), 'session=page-0001&view=nope')).statusCode).toBe(400);
  });
});
