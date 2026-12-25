import Fastify from 'fastify';
import { createServer, type Server, type ServerResponse } from 'node:http';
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
async function deskWith({ words = ['The support ', 'holds.'], status = 200, meanwhile = () => undefined as void, api = true, end = (response) => response.end() }: { words?: string[]; status?: number; meanwhile?: () => void; api?: boolean; end?: (response: ServerResponse) => void } = {}) {
  const asked: Asked[] = [];
  const server: Server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => (body += chunk));
    request.on('end', () => {
      asked.push(JSON.parse(body) as Asked);
      meanwhile();
      response.writeHead(status, { 'content-type': 'text/event-stream' });
      response.write(words.map((content) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`).join(''));
      end(response);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  closers.push(() => new Promise((resolve) => server.close(resolve)));
  const told: ChartAnalysis[] = [];
  const pushed: unknown[] = [];
  const voice = createDeskVoice((event) => pushed.push(event));
  const desk = createDesk(openDatabase(':memory:'), new IbkrDouble({ now: () => SIMULATED_NOW, tickMs: 0 }), () => SIMULATED_NOW, {
    voice,
    hermesDesk: api ? { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, key: 'the-key' } : null,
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
    desk.rules.add('No trade after two losses', SIMULATED_NOW);
    const before = desk.analyses.create({ symbol: 'AAPL', period: '1h', kind: 'standard', session: 'regular', question: '', indicators: [], visible: null }, SIMULATED_NOW - 60_000);
    desk.analyses.record(before.id, { answer: 'Bullish above 190.', bias: 'haussier', chosenIndicators: [], drawingIds: [], plan: null }, SIMULATED_NOW - 30_000);

    const posted = await type('Do I buy?');
    expect(posted.statusCode).toBe(201);
    expect(posted.json()).toMatchObject({ status: 'pending', kind: 'chat', question: 'Do I buy?' });
    await vi.waitFor(() => expect(told).toHaveLength(1));
    expect(told[0]).toMatchObject({ id: posted.json().id, status: 'done', answer: 'The support holds.', bias: null });
    expect(desk.analyses.get(told[0]!.id)).toMatchObject({ status: 'done', answer: 'The support holds.' });

    const [system, ...rest] = asked[0]!.messages;
    expect(system!.content).toMatch(/^Written conversation at the desk, in front of the chart: AAPL on 1D/);
    expect(system!.content).toContain('Answer in written English.');
    expect(system!.content).toContain('Rules he adopted: "No trade after two losses"');
    expect(rest).toEqual([
      { role: 'user', content: expect.stringMatching(/^\[.*, on 1h, standard analysis asked\]$/) },
      { role: 'assistant', content: 'Bullish above 190.' },
      { role: 'user', content: 'Do I buy?' },
    ]);
  });

  it('is answered with the drawings the trader has on his chart, those of the analysis shown, none once hidden', async () => {
    const { desk, asked, told, type } = await deskWith();
    const shown = desk.analyses.create({ symbol: 'AAPL', period: '1D', kind: 'standard', session: 'regular', question: '', indicators: [], visible: null }, SIMULATED_NOW - 60_000);
    desk.drawings.save({ id: 'line', symbol: 'AAPL', tool: 'horizontalRayLine', points: [{ timestamp: SIMULATED_NOW - 60_000, value: 185 }], text: null }, SIMULATED_NOW - 60_000);
    desk.analyses.record(shown.id, { answer: 'Support at 185.', bias: 'haussier', chosenIndicators: [], drawingIds: ['line'], plan: null }, SIMULATED_NOW - 30_000);
    await type('Does this line still hold?');
    await vi.waitFor(() => expect(told).toHaveLength(1));
    expect(asked[0]!.messages[0]!.content).toContain('- horizontalRayLine by you: 185 at');
    desk.prefs.set('analyses-shown', { AAPL: { id: null, at: SIMULATED_NOW } }, SIMULATED_NOW);
    await type('And now?');
    await vi.waitFor(() => expect(told).toHaveLength(2));
    expect(asked[1]!.messages[0]!.content).not.toContain('horizontalRayLine by you');
  });

  it('lets him act on the page it was typed on while he answers, and no longer once he has', async () => {
    const acts: boolean[] = [];
    const show = () => voice.command({ kind: 'show', period: '1h' }, '1h');
    const { voice, told, pushed, type } = await deskWith({ meanwhile: () => acts.push(show()) });
    await type('Switch to one hour');
    await vi.waitFor(() => expect(told).toHaveLength(1));
    expect(acts).toEqual([true]);
    expect(pushed).toContainEqual({ kind: 'command', session: 'page-0001', command: { kind: 'show', period: '1h' }, text: '1h' });
    expect(show()).toBe(false);
  });

  it('leaves the desk to a voice turn already running', async () => {
    const { voice, told, type } = await deskWith();
    voice.begin('voice-page', 'bonjour');
    await type('And there?');
    await vi.waitFor(() => expect(told).toHaveLength(1));
    expect(voice.talking()).toBe(true);
  });

  it('says why when he does not answer, and stays silent on a message deleted meanwhile', async () => {
    const down = await deskWith({ status: 500 });
    await down.type('Are you there?');
    await vi.waitFor(() => expect(down.told).toHaveLength(1));
    expect(down.told[0]).toMatchObject({ status: 'failed', answer: expect.stringMatching(/^Hermes did not answer: .*500/) });
    const mute = await deskWith({ words: [] });
    await mute.type('Are you there?');
    await vi.waitFor(() => expect(mute.told[0]).toMatchObject({ status: 'failed', answer: expect.stringContaining('empty answer') }));

    const gone = await deskWith({ meanwhile: () => void gone.desk.analyses.clear('AAPL') });
    await gone.type('Oublie');
    await vi.waitFor(() => expect(gone.asked).toHaveLength(1));
    await vi.waitFor(() => expect(gone.voice.talking()).toBe(false));
    expect(gone.told).toEqual([]);
  });

  it('says in plain words that the provider is out of credit or that Hermes restarts, never what he wrote instead of an answer', async () => {
    // As Hermes sends it: the provider's refusal as his answer, then the end of a run that failed.
    const refusal = 'Billing or credits exhausted: HTTP 402: This request requires more credits.';
    const broke = await deskWith({ words: [refusal], end: (response) => response.end(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'error' }], error: { message: 'HTTP 402' } })}\n\ndata: [DONE]\n\n`) });
    await broke.type('Are you there?');
    await vi.waitFor(() => expect(broke.told).toHaveLength(1));
    expect(broke.told[0]).toMatchObject({ status: 'failed', answer: 'Hermes did not answer: your AI provider is out of credit. Top it up, or change the model in Settings › Hermes.' });
    const cut = await deskWith({ words: ['The sup'], end: (response) => setTimeout(() => response.destroy(), 20) });
    await cut.type('Are you there?');
    await vi.waitFor(() => expect(cut.told).toHaveLength(1));
    expect(cut.told[0]).toMatchObject({ status: 'failed', answer: 'Hermes did not answer: he is stopped or restarting. Try again in a few minutes.' });
  });

  it('goes to the analyst as before on a desk without his API', async () => {
    const { asked, type } = await deskWith({ api: false });
    const refused = await type('Are you there?');
    // No analysis route on this desk: said, nothing kept waiting.
    expect(refused.statusCode).toBe(409);
    expect(asked).toEqual([]);
  });
});
