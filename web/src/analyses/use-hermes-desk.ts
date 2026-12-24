import { useEffect, useMemo, useRef, useState } from 'react';
import { STREAM_EVENT } from '../../../shared/api.ts';
import type { ChartAnalysis } from '../../../shared/schemas.ts';
import { listen } from '../api.ts';
import { useChartAnalyses } from './use-chart-analyses.ts';

// Hermes on the desk: his analyses of the stock on screen (an answer brings its drawings onto the chart, and is told on
// a banner until read); the one on the chart, the one picked, else the last answered, the others' drawings kept, not
// shown; his window, opened from his bubble at the foot of the screen, the answers in while it was closed counted on
// the bubble, whatever their stock. Closed, the focus goes back to the bubble. `reloadDrawings`: the chart asked for the
// answer's drawings. `draws`: the last answer's drawings land on the chart by themselves; else each waits to be shown.
export function useHermesDesk(shown: string | null, reloadDrawings: () => void, draws: boolean) {
  // Picked by the trader: an analysis, or none; undefined, the desk's own choice.
  const [shownAnalysis, setShownAnalysis] = useState<string | null>();
  useEffect(() => setShownAnalysis(undefined), [shown]);
  const [hermesOpen, setHermesOpen] = useState(false);
  const [unreadAnalyses, setUnreadAnalyses] = useState<readonly ChartAnalysis[]>([]);
  const bubble = useRef<HTMLButtonElement>(null);
  const openHermes = (open: boolean) => {
    setHermesOpen(open);
    if (open) setUnreadAnalyses([]);
    else bubble.current?.focus();
  };
  const [banner, setBanner] = useState<ChartAnalysis | null>(null);
  const analyses = useChartAnalyses(shown, (answered) => {
    if (answered.symbol === shown) {
      if (draws) setShownAnalysis(undefined);
      reloadDrawings();
    }
    if (!hermesOpen) setUnreadAnalyses((unread) => [...unread, answered]);
    setBanner(answered);
  });
  // Drawn or erased by Hermes outside an analysis (by voice) on the stock on screen: the chart asks for its drawings again.
  useEffect(
    () =>
      listen<{ symbol: string }>(STREAM_EVENT.drawings, ({ symbol }) => {
        if (symbol === shown) reloadDrawings();
      }),
    [shown, reloadDrawings],
  );
  const answeredAnalyses = analyses.list?.filter((a) => a.status === 'done') ?? [];
  const shownAnalysisId = shownAnalysis === undefined ? ((draws && answeredAnalyses[0]?.id) || null) : shownAnalysis;
  const hiddenDrawingIds = useMemo(() => answeredAnalyses.filter((a) => a.id !== shownAnalysisId).flatMap((a) => a.drawingIds), [analyses.list, shownAnalysisId]);
  const hermesDrawingIds = useMemo(() => new Set(answeredAnalyses.flatMap((a) => a.drawingIds)), [analyses.list]);
  const hermesPending = analyses.list?.some((a) => a.status === 'pending') ?? false;
  // The last answer come in on another stock than the one on screen (asked by voice, then the chart changed): the bubble
  // leads to it, as the banner does, rather than to the empty conversation of the stock on screen.
  const answerElsewhere = answerElsewhereOf(unreadAnalyses, shown);
  return { analyses, shownAnalysisId, setShownAnalysis, hermesOpen, openHermes, bubble, unread: unreadAnalyses.length, answerElsewhere, banner, setBanner, hiddenDrawingIds, hermesDrawingIds, hermesPending };
}

export function answerElsewhereOf(unread: readonly ChartAnalysis[], shown: string | null): ChartAnalysis | null {
  return unread.findLast((analysis) => analysis.symbol !== shown) ?? null;
}
