import { useEffect, useRef, useState } from 'react';
import { dispose, init, type Chart as KChart } from 'klinecharts';
import { API } from '../../../shared/api.ts';
import { LAB_BARS_SHOWN, type LabRun } from '../../../shared/lab.ts';
import { realTime } from '../../../shared/lab-universe.ts';
import type { Bar, Drawing, TradeSummary } from '../../../shared/schemas.ts';
import { toKLine } from '../chart/bar-feed.ts';
import { registerDrawingOverlays } from '../chart/drawing-overlays.ts';
import { dashStyles, pointsOf, savedLookOf } from '../chart/drawing-look.ts';
import { chartOptions, registerFrenchLocale } from '../chart/theme.ts';
import { formatQty } from '../format.ts';
import { useTheme } from '../theme.ts';
import { readTokens } from '../tokens.ts';
import { usePolled } from './use-lab.ts';
import { t } from '../../../shared/i18n.ts';

const GROUP = 'lab';

type Props = { run: Pick<LabRun, 'id' | 'clock' | 'blind'>; symbol: string; trades: readonly TradeSummary[] };

// A stock's lab chart: its daily bars up to the run's clock, Hermes' drawings on it, and its fills tagged where they
// happened, all on the real calendar (a blind run's bars come shifted). Read only: nothing is drawn or ordered from here.
export function LabChart({ run, symbol, trades }: Props) {
  const { id: runId, clock } = run;
  const container = useRef<HTMLDivElement | null>(null);
  const [chart, setChart] = useState<KChart | null>(null);
  const theme = useTheme();
  const base = `${API.lab}/runs/${encodeURIComponent(runId)}`;
  const { data: bars } = usePolled<Bar[]>(`${base}/bars?symbol=${encodeURIComponent(symbol)}&count=${LAB_BARS_SHOWN}`, 60_000, clock);
  const { data: drawings } = usePolled<Drawing[]>(`${base}/drawings?symbol=${encodeURIComponent(symbol)}`, 60_000, clock);
  const barsRef = useRef<Bar[]>([]);
  barsRef.current = (bars ?? []).map((bar) => ({ ...bar, time: realTime(run, bar.time) }));

  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const tokens = readTokens();
    registerFrenchLocale();
    registerDrawingOverlays(tokens);
    const created = init(element, chartOptions(tokens));
    if (!created) return;
    created.setDataLoader({
      getBars: ({ type, callback }) => callback(type === 'init' ? barsRef.current.map(toKLine) : [], false),
      subscribeBar: () => undefined,
      unsubscribeBar: () => undefined,
    });
    created.setPeriod({ span: 1, type: 'day' });
    const observer = new ResizeObserver(() => created.resize());
    observer.observe(element);
    setChart(created);
    return () => {
      observer.disconnect();
      dispose(created);
      setChart(null);
    };
  }, [theme]);

  // The bars read again (the symbol, the clock) go on the chart.
  useEffect(() => {
    if (!chart || !bars) return;
    chart.setSymbol({ ticker: symbol });
    chart.resetData();
  }, [chart, symbol, bars]);

  // Hermes' drawings and the fills, made again whole at each change.
  useEffect(() => {
    if (!chart || !bars) return;
    chart.removeOverlay({ groupId: GROUP });
    for (const drawing of drawings ?? []) {
      if (drawing.pane) continue;
      chart.createOverlay({
        id: drawing.id,
        groupId: GROUP,
        name: drawing.tool,
        points: pointsOf(drawing).map((point) => ({ ...point, timestamp: realTime(run, point.timestamp) })),
        extendData: drawing.text ?? undefined,
        ...savedLookOf(drawing.tool, drawing.style), ...(drawing.dash ? { styles: dashStyles(drawing.dash) } : {}),
        lock: true,
      });
    }
    for (const trade of trades.filter((trade) => trade.symbol === symbol)) {
      const mark = (at: number, price: number, text: string) => chart.createOverlay({ groupId: GROUP, name: 'simpleTag', points: [{ timestamp: realTime(run, at), value: price }], extendData: text, lock: true });
      if (trade.entryPrice !== null) mark(trade.openedAt, trade.entryPrice, `${trade.side === 'LONG' ? '▲' : '▼'} ${formatQty(trade.qty)}`);
      if (trade.closedAt !== null && trade.exitPrice !== null) mark(trade.closedAt, trade.exitPrice, `× ${formatQty(trade.qty)}`);
    }
  }, [chart, bars, drawings, trades, symbol]);

  return (
    <div className="relative h-[420px] min-h-0 w-full overflow-hidden rounded-control border border-rule">
      <div ref={container} className="h-full w-full" />
      {bars !== null && bars.length === 0 && <p className="absolute inset-0 grid place-items-center text-ink-2">{t('Aucune bougie pour {symbol} dans le labo.', { symbol })}</p>}
    </div>
  );
}
