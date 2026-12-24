import { createServer, type AddressInfo } from 'node:net';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { API } from '../../../shared/api.ts';
import { MAX_SPEECH_BYTES, registerVoiceRoutes } from './voice-routes.ts';

describe('the voice at the desk', () => {
  // Offered without its speech servers, it failed at the first word (24 Dec. 2026).
  it('is installed once Hermes has his key and both speech servers take a connection', async () => {
    const server = createServer().listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    const up = { host: '127.0.0.1', port: (server.address() as AddressInfo).port };
    const missing = { host: 'stt.invalid', port: 10300 };
    const hermes = { url: 'http://127.0.0.1:9', key: 'k' };
    const installed = async (voice: Parameters<typeof registerVoiceRoutes>[1]['voice']) => {
      const app = Fastify();
      registerVoiceRoutes(app, { voice, screen: () => Promise.reject(new Error('not read')), record: () => '', now: Date.now });
      try {
        return (await app.inject(API.voice)).json().installed as boolean;
      } finally {
        await app.close();
      }
    };
    try {
      expect(await installed({ stt: up, tts: up, hermes, voice: 'v' })).toBe(true);
      expect(await installed({ stt: missing, tts: up, hermes, voice: 'v' })).toBe(false);
      expect(await installed({ stt: up, tts: up, hermes: null, voice: 'v' })).toBe(false);
      expect(await installed(null)).toBe(false);
    } finally {
      server.close();
    }
  });
});

describe('a voice turn', () => {
  it('takes a minute of speech, and refuses more', async () => {
    const app = Fastify();
    registerVoiceRoutes(app, { voice: null, screen: () => Promise.reject(new Error('not read')), record: () => '', now: Date.now });
    const view = encodeURIComponent(JSON.stringify({ symbol: 'AAPL', period: '1D' }));
    const turn = (bytes: number) => app.inject({ method: 'POST', url: `${API.voiceTurn}?session=page-0001&view=${view}`, headers: { 'content-type': 'application/octet-stream' }, payload: Buffer.alloc(bytes) });
    try {
      expect(MAX_SPEECH_BYTES).toBe(60 * 16_000 * 2);
      // Read whole, then refused only because this desk has no voice.
      expect((await turn(MAX_SPEECH_BYTES)).statusCode).toBe(503);
      expect((await turn(MAX_SPEECH_BYTES + 2)).statusCode).toBe(413);
    } finally {
      await app.close();
    }
  });
});
