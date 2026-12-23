import { useEffect, useEffectEvent, useState } from 'react';
import { API, STREAM_EVENT } from '../../../shared/api.ts';
import type { AnalysisRequest, ChartAnalysis } from '../../../shared/schemas.ts';
import { deleteJson, errorText, getJson, listen, postJson } from '../api.ts';
import { PAGE_ID } from '../voice/use-voice.ts';

// Hermes' analyses of the stock on screen: asked from the page, answered later through the engine's stream.
export function useChartAnalyses(symbol: string | null, onAnswered: (analysis: ChartAnalysis) => void) {
  const [list, setList] = useState<ChartAnalysis[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const answered = useEffectEvent(onAnswered);

  useEffect(() => {
    if (!symbol) return;
    let current = true;
    setList(null);
    setError(null);
    getJson<ChartAnalysis[]>(`${API.analyses}?symbol=${encodeURIComponent(symbol)}`).then(
      (found) => current && setList(found),
      (failure: unknown) => current && setError(errorText(failure)),
    );
    return () => {
      current = false;
    };
  }, [symbol]);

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
