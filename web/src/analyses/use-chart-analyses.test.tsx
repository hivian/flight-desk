// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChartAnalysis } from '../../../shared/schemas.ts';
import type * as Api from '../api.ts';
import { useChartAnalyses } from './use-chart-analyses.ts';

// The engine's stream, as the page listens to it: the test hands it the answers.
const streamed = vi.hoisted(() => ({ handlers: new Map<string, (data: unknown) => void>() }));
vi.mock('../api.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof Api>()),
  listen: (event: string, onData: (data: unknown) => void) => {
    streamed.handlers.set(event, onData);
    return () => streamed.handlers.delete(event);
  },
}));

const analysis = (id: string, symbol: string): ChartAnalysis =>
  ({ id, symbol, period: '15m', kind: 'standard', question: '', indicators: [], visible: null, status: 'done', answer: 'Reading.', bias: 'neutral', drawingIds: [] }) as unknown as ChartAnalysis;
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

describe('useChartAnalyses', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('takes in an answer asked elsewhere (by voice) when it is of the stock on screen, not of another', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json([analysis('a', 'NVDA')])));
    const onAnswered = vi.fn();
    const { result } = renderHook(() => useChartAnalyses('NVDA', onAnswered));
    await waitFor(() => expect(result.current.list?.map((a) => a.id)).toEqual(['a']));
    act(() => streamed.handlers.get('analysis')!(analysis('b', 'NVDA')));
    act(() => streamed.handlers.get('analysis')!(analysis('c', 'AAPL')));
    expect(result.current.list?.map((a) => a.id)).toEqual(['b', 'a']);
    expect(onAnswered).toHaveBeenCalledTimes(2);
  });

  it('asks, removes one and clears the conversation, its drawings taken off the chart; a refusal is said and nothing is lost', async () => {
    let refuse = false;
    const asked: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method) asked.push(`${init.method} ${url}`);
        if (refuse) return new Response(JSON.stringify({ error: 'Hermes does not answer.' }), { status: 502, headers: { 'content-type': 'application/json' } });
        if (init?.method === 'POST') return json({ ...analysis('new', 'NVDA'), status: 'pending' });
        return init?.method === 'DELETE' ? new Response(null, { status: 204 }) : json([{ ...analysis('a', 'NVDA'), drawingIds: ['d1'] }, { ...analysis('b', 'NVDA'), drawingIds: ['d2', 'd3'] }]);
      }),
    );
    const { result } = renderHook(() => useChartAnalyses('NVDA', vi.fn()));
    await waitFor(() => expect(result.current.list).toHaveLength(2));
    const ids = () => result.current.list?.map((a) => a.id);
    const taken = vi.fn();
    refuse = true;
    const question = { symbol: 'NVDA', period: '15m', kind: 'chat', question: 'Trend?', indicators: [], visible: null } as unknown as Parameters<typeof result.current.ask>[0];
    await act(() => result.current.ask(question));
    await act(() => result.current.remove(result.current.list![0]!, taken));
    await act(() => result.current.clear(taken));
    expect(result.current.error).toBe('Hermes does not answer.');
    expect(result.current.asking).toBe(false);
    expect(ids()).toEqual(['a', 'b']);
    expect(taken).not.toHaveBeenCalled();

    refuse = false;
    await act(() => result.current.ask(question));
    expect(ids()).toEqual(['new', 'a', 'b']);
    expect(result.current.error).toBeNull();
    await act(() => result.current.remove(result.current.list![1]!, taken));
    expect(ids()).toEqual(['new', 'b']);
    expect(taken).toHaveBeenLastCalledWith(['d1']);
    await act(() => result.current.clear(taken));
    expect(ids()).toEqual([]);
    expect(taken).toHaveBeenLastCalledWith(['d2', 'd3']);
    expect(asked.slice(-2)).toEqual(['DELETE /api/analyses/a', 'DELETE /api/analyses?symbol=NVDA']);
  });
});
