import { useEffect, useRef, useState } from 'react';
import { dispose, init, type Chart as KChart } from 'klinecharts';
import { API } from '../../../shared/api.ts';
import { LAB_BARS_SHOWN, type LabRun, type LabTrade } from '../../../shared/lab.ts';
import { realTime } from '../../../shared/lab-universe.ts';
import type { Bar, Drawing, TradeFill } from '../../../shared/schemas.ts';
import { DAY_MS } from '../../../shared/time.ts';
import { toKLine } from '../chart/bar-feed.ts';
import { registerDrawingOverlays } from '../chart/drawing-overlays.ts';
import { dashStyles, pointsOf, savedLookOf } from '../chart/drawing-look.ts';
import { FILL_MARK_OVERLAY, registerFillMarkOverlay, type FillMarkData } from '../chart/fill-mark-overlay.ts';
import { fillMarks } from '../chart/fill-marks.ts';
import { chartOptions, registerFrenchLocale } from '../chart/theme.ts';
import { formatQty, formatQuote } from '../format.ts';
import { useTheme } from '../theme.ts';
import { readTokens, type Tokens } from '../tokens.ts';
import { usePolled } from './use-lab.ts';
import { planSegments, registerTradePlanOverlay, TRADE_PLAN_OVERLAY, type TradePlanData } from './trade-overlay.ts';
import { t } from '../../../shared/i18n.ts';

const GROUP = 'lab';
const CANDLE_PANE = 'candle_pane';
// Around a trade: about twenty sessions before its order for the setup it read, a week after its exit.
const BEFORE_MS = 30 * DAY_MS;
const AFTER_MS = 10 * DAY_MS;
// The trade's bars fill the width, a few bars' room on the right: never thinner than a hairline nor wider than 24 px.
const BAR_SPACE = { min: 2, max: 24, margin: 4 };

type Props = { run: Pick<LabRun, 'id' | 'clock' | 'blind'>; symbol: string; trades: readonly LabTrade[]; focus?: LabTrade };

// The fills of the trades shown, as the desk's chart marks its own: bought from the left, sold from the right.
const fillsOf = (trades: readonly LabTrade[]): TradeFill[] =>
  trades.flatMap((trade) => trade.steps.flatMap((step) => (step.kind === 'fill' ? [{ at: step.at, qty: step.qty, price: step.price, action: (step.role === 'entry') === (trade.side === 'LONG') ? ('BUY' as const) : ('SELL' as const) }] : [])));

// A stock's lab chart: its daily bars up to the run's clock, Hermes' drawings on it, and its fills marked where they
// happened, all on the real calendar (a blind run's bars come shifted). With a trade in focus: the bars around it, its
// plan drawn from its orders (entry, stop and target, the stop's moves as steps) and its own drawings while it is open.
// Read only: nothing is drawn or ordered from here.
export function LabChart({ run, symbol, trades, focus }: Props) {
  const { id: runId, clock } = run;
  const container = useRef<HTMLDivElement | null>(null);
  const [chart, setChart] = useState<KChart | null>(null);
  const [tokens, setTokens] = useState<Tokens | null>(null);
  const theme = useTheme();
  const base = `${API.lab}/runs/${encodeURIComponent(runId)}`;
  const span = focus ? `&from=${focus.openedAt - BEFORE_MS}&to=${(focus.closedAt ?? clock) + AFTER_MS}` : `&count=${LAB_BARS_SHOWN}`;
  const { data: bars } = usePolled<Bar[]>(`${base}/bars?symbol=${encodeURIComponent(symbol)}${span}`, 60_000, clock);
  // A closed trade's drawings went with it (lab_draw ties them to its bracket): its chart shows its orders alone.
  const drawingsUrl = !focus ? `${base}/drawings?symbol=${encodeURIComponent(symbol)}` : focus.closedAt === null && focus.bracket ? `${base}/drawings?bracket=${encodeURIComponent(focus.bracket)}` : null;
  const { data: drawings } = usePolled<Drawing[]>(drawingsUrl, 60_000, clock);
  const barsRef = useRef<Bar[]>([]);
  barsRef.current = (bars ?? []).map((bar) => ({ ...bar, time: realTime(run, bar.time) }));

  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const read = readTokens();
    registerFrenchLocale();
    registerDrawingOverlays(read);
    registerFillMarkOverlay();
    registerTradePlanOverlay();
    const created = init(element, chartOptions(read));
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
    setTokens(read);
    return () => {
      observer.disconnect();
      dispose(created);
      setChart(null);
    };
  }, [theme]);

  // The bars read again (the symbol, the clock, the trade) go on the chart; a trade's fill the width.
  useEffect(() => {
    if (!chart || !bars) return;
    chart.setSymbol({ ticker: symbol });
    chart.resetData();
    const width = chart.getSize()?.width;
    if (focus && width && bars.length > 0) chart.setBarSpace(Math.min(BAR_SPACE.max, Math.max(BAR_SPACE.min, width / (bars.length + BAR_SPACE.margin))));
  }, [chart, symbol, bars, focus?.id]);

  // Hermes' drawings, the fills and the trade's plan, made again whole at each change.
  useEffect(() => {
    if (!chart || !bars || !tokens) return;
    chart.removeOverlay({ groupId: GROUP });
    const real = (at: number) => realTime(run, at);
    for (const drawing of drawings ?? []) {
      if (drawing.pane || drawing.symbol !== symbol) continue;
      chart.createOverlay({
        id: drawing.id,
        groupId: GROUP,
        name: drawing.tool,
        points: pointsOf(drawing).map((point) => ({ ...point, timestamp: real(point.timestamp) })),
        extendData: drawing.text ?? undefined,
        ...savedLookOf(drawing.tool, drawing.style), ...(drawing.dash ? { styles: dashStyles(drawing.dash) } : {}),
        lock: true,
      });
    }
    if (focus?.plan) {
      const segments = planSegments(focus, bars.map((bar) => bar.time), bars.at(-1)?.time ?? clock, {
        entry: (price) => t('Entrée moyenne {price}', { price: formatQuote(price) }),
        level: (level, price) => {
          const text = level === 'stop' ? t('Stop {price}', { price: formatQuote(price) }) : t('Objectif {price}', { price: formatQuote(price) });
          const source = level === 'stop' ? focus.plan!.stopSource : focus.plan!.targetSource;
          return source === 'risk' || source === 'order' ? `${text} · ${t('reconstitué')}` : text;
        },
        moved: (price) => `→ ${formatQuote(price)}`,
        undated: (level, price) => (level === 'stop' ? t('Stop {price}, déplacé à une date non enregistrée', { price: formatQuote(price) }) : t('Objectif {price}, déplacé à une date non enregistrée', { price: formatQuote(price) })),
      }).map((segment) => ({ ...segment, from: real(segment.from), to: real(segment.to) }));
      const data: TradePlanData = { segments, tokens };
      // The price scale reaches every level of the plan, not only the bars: a stop under every low stays in sight.
      const prices = segments.map((segment) => segment.price);
      const [low, high] = [Math.min(...prices), Math.max(...prices)];
      chart.overrideYAxis({
        paneId: CANDLE_PANE,
        createRange: ({ defaultRange: range }) => {
          const [from, to] = [Math.min(range.from, low), Math.max(range.to, high)];
          return from === range.from && to === range.to ? range : { ...range, from, to, range: to - from, realFrom: from, realTo: to, realRange: to - from, displayFrom: from, displayTo: to, displayRange: to - from };
        },
      });
      chart.createOverlay({ groupId: GROUP, name: TRADE_PLAN_OVERLAY, points: [{ timestamp: real(focus.plan.placedAt), value: focus.plan.stop ?? focus.entryPrice ?? 0 }], extendData: data, lock: true });
    }
    const shown = focus ? [focus] : trades.filter((trade) => trade.symbol === symbol);
    const fills = fillsOf(shown).map((fill) => ({ ...fill, at: real(fill.at) }));
    for (const mark of fillMarks(fills, barsRef.current.map((bar) => ({ timestamp: bar.time })))) {
      const sign = mark.buy ? 1 : -1;
      const data: FillMarkData = { buy: mark.buy, orders: mark.orders.map(({ qty, price }) => ({ price, text: `${formatQty(sign * qty, true)} @ ${formatQuote(price)}` })), tokens };
      chart.createOverlay({ id: mark.id, groupId: GROUP, name: FILL_MARK_OVERLAY, points: [{ timestamp: mark.timestamp, value: mark.orders[0]!.price }], extendData: data, lock: true });
    }
  }, [chart, tokens, bars, drawings, trades, symbol, focus]);

  return (
    <div className={`relative ${focus ? 'h-[min(460px,60vh)]' : 'h-[420px]'} min-h-0 w-full overflow-hidden rounded-control border border-rule`}>
      <div ref={container} className="h-full w-full" />
      {bars !== null && bars.length === 0 && <p className="absolute inset-0 grid place-items-center text-ink-2">{t('Aucune bougie pour {symbol} dans le labo.', { symbol })}</p>}
    </div>
  );
}
