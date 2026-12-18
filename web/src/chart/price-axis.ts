import type { Chart, Point } from 'klinecharts';
import type { PriceScale } from './chart-prefs.ts';
import { CANDLE_PANE } from './theme.ts';

// The candles' price axis: it fits the candles alone, as on TradingView. A plan or an order far off leaves them their
// height; it is reached by dragging the axis, or put back by resetting the view.

export type Span = readonly [number, number];

// klinecharts' default gaps, empty bands above and below the prices, and its default space between candles.
const AXIS_GAP = { top: 0.2, bottom: 0.1 };
const DEFAULT_BAR_SPACE = 10;

// The price at a height of the chart, counted from its top: none outside the candles' pane.
export function priceAt(chart: Chart, y: number): number | null {
  const pane = chart.getSize(CANDLE_PANE);
  if (!pane || y < pane.top || y > pane.top + pane.height) return null;
  const [point] = chart.convertFromPixel([{ y: y - pane.top }], { paneId: CANDLE_PANE }) as Partial<Point>[];
  return point?.value !== undefined && point.value > 0 ? point.value : null;
}

// The prices the candles' pane shows within its gaps.
export function visiblePrices(chart: Chart): Span | null {
  const height = chart.getSize(CANDLE_PANE)?.height;
  if (!height) return null;
  const [top, bottom] = chart.convertFromPixel([{ y: height * AXIS_GAP.top }, { y: height * (1 - AXIS_GAP.bottom) }], { paneId: CANDLE_PANE }) as Partial<Point>[];
  return top?.value !== undefined && bottom?.value !== undefined ? [bottom.value, top.value] : null;
}

// Naming the axis makes klinecharts build it again: its range fits the candles anew, a drag of the axis undone.
export const setPriceScale = (chart: Chart, scale: PriceScale) => chart.overrideYAxis({ paneId: CANDLE_PANE, name: scale });

// TradingView's « Reset chart view »: the default zoom, the last candle in view, the price axis on the candles.
export function resetView(chart: Chart, scale: PriceScale): void {
  chart.setBarSpace(DEFAULT_BAR_SPACE);
  chart.scrollToRealTime();
  setPriceScale(chart, scale);
}
