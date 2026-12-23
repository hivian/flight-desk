import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { API } from '../../../shared/api.ts';
import { MAX_SPEECH_BYTES, registerVoiceRoutes } from './voice-routes.ts';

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
