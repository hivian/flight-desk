import { useEffect, useEffectEvent, useRef, useState, type RefObject } from 'react';
import type { ChartSession } from '../../../shared/schemas.ts';
import { dispose, init, type Chart as KChart } from 'klinecharts';
import { useTheme } from '../theme.ts';
import { readTokens, type Tokens } from '../tokens.ts';
import { registerAccountLineOverlay } from './account-line-overlay.ts';
import { registerAxisTagsOverlay } from './axis-tags.ts';
import { registerSessionLineOverlay } from './session-line-overlay.ts';
import { registerEventMarkOverlay } from './event-mark-overlay.ts';
import { registerFillMarkOverlay } from './fill-mark-overlay.ts';
import { createBarFeed } from './bar-feed.ts';
import { registerCustomIndicators } from './custom-indicators.ts';
import { registerDrawingOverlays } from './drawing-overlays.ts';
import { registerPositionOverlay } from './position-overlay.ts';
import { chartOptions, registerFrenchLocale } from './theme.ts';
import { registerThinRects } from './thin-rects.ts';
import { registerVolumeBars } from './volume-bars.ts';

export function useKlineChart(
  container: RefObject<HTMLDivElement | null>,
  onLastPrice: (symbol: string, price: number) => void,
  session: ChartSession,
) {
  // Read by the bar feed at each request; a change reloads the chart's bars.
  const sessionRef = useRef(session);
  const [chart, setChart] = useState<KChart | null>(null);
  const [tokens, setTokens] = useState<Tokens | null>(null);
  const [dataset, setDataset] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // Asked again by the trader, until the broker answers.
  const [retrying, setRetrying] = useState(false);
  const reportPrice = useEffectEvent((symbol: string, price: number) => onLastPrice(symbol, price));
  // The chart paints with the colours read when it is made: a theme change makes it again.
  const theme = useTheme();

  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const t = readTokens();
    let disposed = false;
    let created: KChart | null = null;
    // Hidden behind another view, the chart is fitted into no width (klinecharts watches its size too) and drops the room
    // after the last candle, where the plan's box lives. It shows on the last candle again, with its usual room, if it was
    // on it or was made hidden (the theme changed in the settings); back in the history, it stays where it was.
    let backToLast = false;
    const observer = new ResizeObserver(() => {
      if (!created) return;
      if (element.clientWidth === 0) {
        backToLast ||= created.getOffsetRightDistance() > 0;
        return;
      }
      const chart = created;
      chart.resize();
      // Once the resize is laid out (klinecharts does it after this task): scrolled before, it would fit no width again.
      if (backToLast) requestAnimationFrame(() => !disposed && chart.scrollToRealTime());
      backToLast = false;
    });

    void document.fonts
      .load(`${t.fontSize}px ${t.font}`)
      .catch(() => undefined)
      .then(() => {
        if (disposed) return;
        registerFrenchLocale();
        registerThinRects();
        registerPositionOverlay();
        registerAccountLineOverlay();
        registerAxisTagsOverlay();
        registerSessionLineOverlay();
        registerEventMarkOverlay();
        registerFillMarkOverlay();
        registerVolumeBars(t);
        registerCustomIndicators(t);
        registerDrawingOverlays(t);
        backToLast = element.clientWidth === 0;
        const kchart = init(element, chartOptions(t));
        if (!kchart) return;
        created = kchart;
        kchart.setDataLoader(
          createBarFeed({
            current: () => ({ ticker: kchart.getSymbol()?.ticker, period: kchart.getPeriod() }),
            session: () => sessionRef.current,
            onLoaded: (key) => {
              setLoadError(null);
              setRetrying(false);
              setDataset(key);
            },
            onLoadError: (message) => {
              setLoadError(message);
              setRetrying(false);
            },
            onLastPrice: (symbol, price) => reportPrice(symbol, price),
          }),
        );
        observer.observe(element);
        setTokens(t);
        setChart(kchart);
      });

    return () => {
      disposed = true;
      observer.disconnect();
      if (created) dispose(created);
      setChart(null);
      // The next chart has no data yet: what waits for its data (the plan, the account lines) must wait again.
      setDataset(null);
    };
  }, [container, theme]);

  useEffect(() => {
    if (sessionRef.current === session) return;
    sessionRef.current = session;
    chart?.resetData();
  }, [chart, session]);

  const retry = () => {
    if (!chart) return;
    setRetrying(true);
    chart.resetData();
  };
  return { chart, tokens, dataset, loadError, retrying, retry };
}
