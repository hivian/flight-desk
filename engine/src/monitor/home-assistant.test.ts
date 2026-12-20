import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChartAnalysis } from '../../../shared/schemas.ts';
import { homeAssistantNotifier, spokenVerdict } from './home-assistant.ts';

const analysis: ChartAnalysis = {
  id: 'a1', symbol: 'NVDA', period: '1D', kind: 'standard', question: '', indicators: [], visible: null, session: 'regular', status: 'done',
  answer: 'Haussier à **trois semaines** : la correction est finie.\nLe volume confirme.\n## En bref\n- détail',
  bias: 'haussier', outcome: { closeAt: null, close5: null, close20: null, benchmarkAt: null, benchmark5: null, benchmark20: null, planHit: null }, chosenIndicators: [], drawingIds: [], plan: null, requestedAt: 1, answeredAt: 2,
};

describe('Home Assistant notifier', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reads the verdict before the first heading, bold marks gone, on one line', () => {
    expect(spokenVerdict(analysis)).toBe('Haussier à trois semaines : la correction est finie. Le volume confirme.');
    expect(spokenVerdict({ ...analysis, answer: null })).toBe('');
  });

  it('posts the analysis with its spoken message to the webhook, and says when Home Assistant refuses', async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    await homeAssistantNotifier('http://ha/api/webhook/x')(analysis);
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://ha/api/webhook/x');
    expect(JSON.parse(init.body as string)).toMatchObject({ event: 'analysis', status: 'done', symbol: 'NVDA', bias: 'haussier', message: 'NVDA : Haussier à trois semaines : la correction est finie. Le volume confirme.' });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 404 })));
    await expect(homeAssistantNotifier('http://ha/api/webhook/x')(analysis)).rejects.toThrow('404');
  });
});
