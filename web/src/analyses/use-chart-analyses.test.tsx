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
  ({ id, symbol, period: '15m', kind: 'standard', question: '', indicators: [], visible: null, status: 'done', answer: 'Lecture.', bias: 'neutre', drawingIds: [] }) as unknown as ChartAnalysis;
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
});
