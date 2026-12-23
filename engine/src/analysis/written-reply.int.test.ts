import Fastify from 'fastify';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { API } from '../../../shared/api.ts';
import type { ChartAnalysis } from '../../../shared/schemas.ts';
import { openDatabase } from '../db/database.ts';
import { createDesk } from '../desk.ts';
import { SIMULATED_NOW } from '../test-fixtures.ts';
import { IbkrDouble } from '../testing/ibkr-double.ts';
import { createDeskVoice } from '../voice/desk-voice.ts';
import { registerAnalysisRoutes } from './analysis-routes.ts';

const closers: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});
type Asked = { messages: { role: string; content: string }[] };

// The desk with Hermes' API answering from this machine: `meanwhile` runs while he answers.
async function deskWith({ words = ['Le support ', 'tient.'], status = 200, meanwhile = () => undefined as void, api = true }: { words?: string[]; status?: number; meanwhile?: () => void; api?: boolean } = {}) {
  const asked: Asked[] = [];
  const server: Server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => (body += chunk));
    request.on('end', () => {
      asked.push(JSON.parse(body) as Asked);
      meanwhile();
      response.writeHead(status, { 'content-type': 'text/event-stream' });
      response.end(words.map((content) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`).join(''));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  closers.push(() => new Promise((resolve) => server.close(resolve)));
  const told: ChartAnalysis[] = [];
  const pushed: unknown[] = [];
  const voice = createDeskVoice((event) => pushed.push(event));
  const desk = createDesk(openDatabase(':memory:'), new IbkrDouble({ now: () => SIMULATED_NOW, tickMs: 0 }), () => SIMULATED_NOW, {
    voice,
    hermesDesk: api ? { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, key: 'la-cle' } : null,
    onAnalysis: (analysis) => told.push(analysis),
  });
  const app = Fastify();
  closers.unshift(() => app.close());
  registerAnalysisRoutes(app, desk);
  const type = (question: string) => app.inject({ method: 'POST', url: API.analyses, payload: { symbol: 'AAPL', period: '1D', kind: 'chat', question, page: 'page-0001' } });
  return { desk, voice, asked, told, pushed, type };
}

describe('a message typed to Hermes', () => {
  it('is kept at once, then answered by the Hermes of the desk with the chart, the trader’s record and the exchanges before', async () => {
    const { desk, asked, told, type } = await deskWith();
    desk.rules.add('Pas de trade après deux pertes', SIMULATED_NOW);
    const before = desk.analyses.create({ symbol: 'AAPL', period: '1h', kind: 'standard', session: 'regular', question: '', indicators: [], visible: null }, SIMULATED_NOW - 60_000);
    desk.analyses.record(before.id, { answer: 'Haussier au-dessus de 190.', bias: 'haussier', chosenIndicators: [], drawingIds: [], plan: null }, SIMULATED_NOW - 30_000);

    const posted = await type('J’achète ?');
    expect(posted.statusCode).toBe(201);
    expect(posted.json()).toMatchObject({ status: 'pending', kind: 'chat', question: 'J’achète ?' });
    await vi.waitFor(() => expect(told).toHaveLength(1));
    expect(told[0]).toMatchObject({ id: posted.json().id, status: 'done', answer: 'Le support tient.', bias: null });
    expect(desk.analyses.get(told[0]!.id)).toMatchObject({ status: 'done', answer: 'Le support tient.' });

    const [system, ...rest] = asked[0]!.messages;
    expect(system!.content).toMatch(/^Written conversation at the desk, in front of the chart: AAPL on 1D/);
    expect(system!.content).toContain('answer in written French');
    expect(system!.content).toContain('Rules he adopted: « Pas de trade après deux pertes »');
    expect(rest).toEqual([
      { role: 'user', content: expect.stringMatching(/^\[.*, on 1h, standard analysis asked\]$/) },
      { role: 'assistant', content: 'Haussier au-dessus de 190.' },
      { role: 'user', content: 'J’achète ?' },
    ]);
  });

  it('lets him act on the page it was typed on while he answers, and no longer once he has', async () => {
    const acts: boolean[] = [];
    const show = () => voice.command({ kind: 'show', period: '1h' }, '1h');
    const { voice, told, pushed, type } = await deskWith({ meanwhile: () => acts.push(show()) });
    await type('Passe en une heure');
    await vi.waitFor(() => expect(told).toHaveLength(1));
    expect(acts).toEqual([true]);
    expect(pushed).toContainEqual({ kind: 'command', session: 'page-0001', command: { kind: 'show', period: '1h' }, text: '1h' });
    expect(show()).toBe(false);
  });

  it('leaves the desk to a voice turn already running', async () => {
    const { voice, told, type } = await deskWith();
    voice.begin('voice-page', 'bonjour');
    await type('Et là ?');
    await vi.waitFor(() => expect(told).toHaveLength(1));
    expect(voice.talking()).toBe(true);
  });

  it('says why when he does not answer, and stays silent on a message deleted meanwhile', async () => {
    const down = await deskWith({ status: 500 });
    await down.type('Tu es là ?');
    await vi.waitFor(() => expect(down.told).toHaveLength(1));
    expect(down.told[0]).toMatchObject({ status: 'failed', answer: expect.stringMatching(/^Hermes n’a pas répondu : .*500/) });
    const mute = await deskWith({ words: [] });
    await mute.type('Tu es là ?');
    await vi.waitFor(() => expect(mute.told[0]).toMatchObject({ status: 'failed', answer: expect.stringContaining('réponse vide') }));

    const gone = await deskWith({ meanwhile: () => void gone.desk.analyses.clear('AAPL') });
    await gone.type('Oublie');
    await vi.waitFor(() => expect(gone.asked).toHaveLength(1));
    await vi.waitFor(() => expect(gone.voice.talking()).toBe(false));
    expect(gone.told).toEqual([]);
  });

  it('goes to the analyst as before on a desk without his API', async () => {
    const { asked, type } = await deskWith({ api: false });
    const refused = await type('Tu es là ?');
    // No analysis route on this desk: said, nothing kept waiting.
    expect(refused.statusCode).toBe(409);
    expect(asked).toEqual([]);
  });
});
