import { useEffect, useEffectEvent, useState } from 'react';
import { API, STREAM_EVENT } from '../../../shared/api.ts';
import type { AnalysisRequest, ChartAnalysis } from '../../../shared/schemas.ts';
import { deleteJson, errorText, getJson, listen, postJson } from '../api.ts';
import { ENGINE_RETRY_MS } from '../use-engine.ts';
import { PAGE_ID } from '../voice/use-voice.ts';

// The analyses of a stock, asked for again until the engine answers; what it returns stops it.
function readAnalyses(symbol: string, onRead: (kept: ChartAnalysis[]) => void, onFailed: (failure: unknown) => void = () => {}) {
  let current = true;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const ask = () =>
    void getJson<ChartAnalysis[]>(`${API.analyses}?symbol=${encodeURIComponent(symbol)}`).then(
      (kept) => current && onRead(kept),
      (failure: unknown) => {
        if (!current) return;
        onFailed(failure);
        retry = setTimeout(ask, ENGINE_RETRY_MS);
      },
    );
  ask();
  return () => {
    current = false;
    clearTimeout(retry);
  };
}

// Hermes' analyses of the stock on screen: asked from the page, answered later through the engine's stream. `wanted`: the
// one to show; picked on another device or opened from a notification, it may have been answered while this page slept,
// and `onSought` tells whether the engine has it, or it was deleted.
export function useChartAnalyses(symbol: string | null, onAnswered: (analysis: ChartAnalysis) => void, wanted: string | null = null, onSought: (found: boolean) => void = () => {}) {
  const [list, setList] = useState<ChartAnalysis[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const answered = useEffectEvent(onAnswered);
  const sought = useEffectEvent(onSought);

  useEffect(() => {
    if (!symbol) return;
    setList(null);
    setError(null);
    return readAnalyses(
      symbol,
      (kept) => {
        setList(kept);
        setError(null);
      },
      (failure) => setError(errorText(failure)),
    );
  }, [symbol]);

  const answers = (kept: ChartAnalysis[]) => kept.some((a) => a.id === wanted && a.status !== 'pending');
  const missing = wanted !== null && list !== null && !answers(list);
  useEffect(() => {
    if (!symbol || !missing) return;
    return readAnalyses(symbol, (kept) => {
      if (answers(kept)) setList(kept);
      sought(answers(kept));
    });
    // The list changed meanwhile (a question sent, an analysis deleted): read again, not to undo it.
  }, [symbol, wanted, missing, list]);

  // An answer the page did not ask for itself (asked by voice) joins the list when it is of the stock on screen.
  const received = useEffectEvent((analysis: ChartAnalysis) => {
    setList((current) => {
      if (!current) return current;
      if (current.some((a) => a.id === analysis.id)) return current.map((a) => (a.id === analysis.id ? analysis : a));
      return analysis.symbol === symbol ? [analysis, ...current] : current;
    });
    answered(analysis);
  });
  useEffect(() => listen<ChartAnalysis>(STREAM_EVENT.analysis, (analysis) => received(analysis)), []);

  return {
    list,
    error,
    asking,
    ask: async (request: AnalysisRequest) => {
      setAsking(true);
      setError(null);
      try {
        const created = await postJson<ChartAnalysis>(API.analyses, { ...request, page: PAGE_ID });
        setList((current) => [created, ...(current ?? [])]);
      } catch (failure) {
        setError(errorText(failure));
      } finally {
        setAsking(false);
      }
    },
    // The conversation on the stock cleared with Hermes' drawings, which `onCleared` takes off the chart: the next
    // question starts fresh.
    clear: async (onCleared: (drawingIds: readonly string[]) => void) => {
      if (!symbol) return;
      try {
        await deleteJson(`${API.analyses}?symbol=${encodeURIComponent(symbol)}`);
        onCleared((list ?? []).flatMap((a) => a.drawingIds));
        setList([]);
      } catch (failure) {
        setError(errorText(failure));
      }
    },
    // The analysis and the drawings it left: `onRemoved` takes them off the chart.
    remove: async (analysis: ChartAnalysis, onRemoved: (drawingIds: readonly string[]) => void) => {
      try {
        await deleteJson(`${API.analyses}/${analysis.id}`);
        setList((current) => current?.filter((a) => a.id !== analysis.id) ?? current);
        onRemoved(analysis.drawingIds);
      } catch (failure) {
        setError(errorText(failure));
      }
    },
  };
}
