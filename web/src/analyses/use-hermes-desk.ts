import { useEffect, useMemo, useRef, useState } from 'react';
import { STREAM_EVENT } from '../../../shared/api.ts';
import type { ChartAnalysis } from '../../../shared/schemas.ts';
import { SHOWN_ANALYSES_PREF, shownAnalysesOf, shownAnalysisOf, type ShownAnalyses } from '../../../shared/shown-analysis.ts';
import { listen } from '../api.ts';
import { useRemotePrefs } from '../use-remote-prefs.ts';
import { useChartAnalyses } from './use-chart-analyses.ts';

const PICKS_STORAGE_KEY = 'flight-desk:analyses-shown';
function loadPicks(): ShownAnalyses {
  try {
    return shownAnalysesOf(JSON.parse(localStorage.getItem(PICKS_STORAGE_KEY) ?? '{}'));
  } catch {
    return {};
  }
}

// Hermes on the desk: his analyses of the stock on screen (an answer brings its drawings onto the chart, and is told on
// a banner until read); the one on the chart (shared/shown-analysis.ts), the others' drawings kept, not
// shown; his window, opened from his bubble at the foot of the screen, the answers in while it was closed counted on
// the bubble, whatever their stock. Closed, the focus goes back to the bubble. `reloadDrawings`: the chart asked for the
// answer's drawings. `draws`: his drawings land on the chart by themselves; else each analysis waits to be shown.
export function useHermesDesk(shown: string | null, reloadDrawings: () => void, draws: boolean) {
  const [picks, setPicks] = useRemotePrefs(SHOWN_ANALYSES_PREF, PICKS_STORAGE_KEY, loadPicks, shownAnalysesOf);
  const [hermesOpen, setHermesOpen] = useState(false);
  const [unreadAnalyses, setUnreadAnalyses] = useState<readonly ChartAnalysis[]>([]);
  const bubble = useRef<HTMLButtonElement>(null);
  const openHermes = (open: boolean) => {
    setHermesOpen(open);
    if (open) setUnreadAnalyses([]);
    else bubble.current?.focus();
  };
  const [banner, setBanner] = useState<ChartAnalysis | null>(null);
  const pick = shown === null ? undefined : picks[shown];
  // Opened from a banner or a notification, its symbol's analyses not read yet, perhaps.
  const [opened, setOpened] = useState<{ symbol: string; id: string } | null>(null);
  const openedHere = opened?.symbol === shown ? opened?.id : undefined;
  const analyses = useChartAnalyses(
    shown,
    (answered) => {
      if (answered.symbol === shown) reloadDrawings();
      if (!hermesOpen) setUnreadAnalyses((unread) => [...unread, answered]);
      setBanner(answered);
    },
    openedHere ?? pick?.id,
    (found) => (found ? reloadDrawings() : setOpened(null)),
  );
  // Drawn or erased by Hermes outside an analysis (by voice) on the stock on screen: the chart asks for its drawings again.
  useEffect(
    () =>
      listen<{ symbol: string }>(STREAM_EVENT.drawings, ({ symbol }) => {
        if (symbol === shown) reloadDrawings();
      }),
    [shown, reloadDrawings],
  );
  const answeredAnalyses = analyses.list?.filter((a) => a.status === 'done') ?? [];
  const lastAnswerAt = Math.max(0, ...answeredAnalyses.map((a) => a.answeredAt ?? 0));
  const shownAnalysisId = shownAnalysisOf(pick, answeredAnalyses, draws);
  const pickAnalysis = (id: string | null) => {
    setOpened(null);
    if (shown !== null) setPicks((current) => ({ ...current, [shown]: { id, at: lastAnswerAt } }));
  };
  // Read, the one opened is the one picked; a failure or a plain reply has nothing to show, and leaves the chart as it is.
  const read = openedHere === undefined ? undefined : analyses.list?.find((a) => a.id === openedHere && a.status !== 'pending');
  useEffect(() => {
    if (!read) return;
    if (read.status === 'done' && read.drawingIds.length > 0) pickAnalysis(read.id);
    else setOpened(null);
  }, [read]);
  const hiddenDrawingIds = useMemo(() => answeredAnalyses.filter((a) => a.id !== shownAnalysisId).flatMap((a) => a.drawingIds), [analyses.list, shownAnalysisId]);
  const hermesDrawingIds = useMemo(() => new Set(answeredAnalyses.flatMap((a) => a.drawingIds)), [analyses.list]);
  const hermesPending = analyses.list?.some((a) => a.status === 'pending') ?? false;
  // The last answer come in on another stock than the one on screen (asked by voice, then the chart changed): the bubble
  // leads to it, as the banner does, rather than to the empty conversation of the stock on screen.
  const answerElsewhere = answerElsewhereOf(unreadAnalyses, shown);
  return { analyses, shownAnalysisId, pickAnalysis, openAnalysis: (symbol: string, id: string) => setOpened({ symbol, id }), hermesOpen, openHermes, bubble, unread: unreadAnalyses.length, answerElsewhere, banner, setBanner, hiddenDrawingIds, hermesDrawingIds, hermesPending };
}

export function answerElsewhereOf(unread: readonly ChartAnalysis[], shown: string | null): ChartAnalysis | null {
  return unread.findLast((analysis) => analysis.symbol !== shown) ?? null;
}
