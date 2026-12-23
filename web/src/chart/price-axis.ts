import type { AxisCreateRangeCallback, Chart, Point } from 'klinecharts';
import type { PriceScale } from './chart-prefs.ts';
import { HLC_BAND } from './custom-indicators.ts';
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

// The prices the candles' pane shows, from its bottom edge to its top one: its empty bands included, the room a new
// plan may take beyond the candles.
export function visiblePrices(chart: Chart): Span | null {
  const height = chart.getSize(CANDLE_PANE)?.height;
  if (!height) return null;
  const [top, bottom] = chart.convertFromPixel([{ y: 0 }, { y: height }], { paneId: CANDLE_PANE }) as Partial<Point>[];
  return top?.value !== undefined && bottom?.value !== undefined ? [bottom.value, top.value] : null;
}

// klinecharts writes the highest candle's price 7 px above its wick, the text centred there.
const HIGH_MARK_RISE = 7;
const MARK_CLEARANCE = 2;
// The band above the prices never takes more than this share of the pane: a short pane still shows its candles.
const MAX_ROOM = 0.5;

// The height, from the pane's top, that the highest candle and its price mark stay under: the legend, its rows under
// the buy and sell buttons, one per indicator drawn on the prices (the HLC band has none).
function legendRoom(chart: Chart): number {
  const { candle, indicator } = chart.getStyles();
  const { size, marginTop, marginBottom } = indicator.tooltip.title;
  const rows = chart.getIndicators({ paneId: CANDLE_PANE }).filter((each) => each.name !== HLC_BAND).length;
  return candle.tooltip.offsetTop + rows * (marginTop + size + marginBottom) + HIGH_MARK_RISE + candle.priceMark.high.textSize / 2 + MARK_CLEARANCE;
}

// klinecharts' own ranges of the two scales, before its gaps (its logarithm: log10(1 + price)).
const REAL: Record<PriceScale, (price: number) => number> = { normal: (price) => price, logarithm: (price) => (price < 0 ? -Math.log10(1 - price) : Math.log10(1 + price)) };

// The candles' range, its top raised so that the band klinecharts then adds above it holds the legend: 20 % of the
// range is less than the legend once indicator panes have shortened the price pane, and the highest price was written
// over it. Raised by r, the band takes (r + top·(1 + r)) / (spread·(1 + r)) of the pane, solved for r.
const clearOfLegend =
  (scale: PriceScale): AxisCreateRangeCallback =>
  ({ chart, defaultRange: range }) => {
    const [from, to] = [REAL[scale](range.from), REAL[scale](range.to)];
    const height = chart.getSize(CANDLE_PANE)?.height ?? 0;
    const room = height > 0 ? Math.min(MAX_ROOM, legendRoom(chart) / height) : 0;
    const spread = 1 + AXIS_GAP.top + AXIS_GAP.bottom;
    const raise = Math.max(0, (room * spread - AXIS_GAP.top) / (1 + AXIS_GAP.top - room * spread));
    const top = to + (to - from) * raise;
    return { ...range, realFrom: from, realTo: top, realRange: top - from };
  };

// An order being written: the price it is read against in the middle of the pane, `levels` (its stop, its target) in view
// with the candles. Taken as the order opens: followed live, the axis would run away from a line dragged past its edge.
const aroundPrice =
  (scale: PriceScale, price: number, levels: readonly number[]): AxisCreateRangeCallback =>
  ({ defaultRange: range }) => {
    const [middle, ...far] = [price, range.from, range.to, ...levels].map(REAL[scale]) as [number, ...number[]];
    // Half the pane, klinecharts' bands counted in it: what is over the price and what is under it both hold.
    const spread = 1 + AXIS_GAP.top + AXIS_GAP.bottom;
    const [over, under] = [1 - (2 * AXIS_GAP.top) / spread, 1 - (2 * AXIS_GAP.bottom) / spread];
    const half = Math.max(...far.map((value) => (value > middle ? (value - middle) / over : (middle - value) / under)));
    const [from, to] = [middle - half * under, middle + half * over];
    return { ...range, realFrom: from, realTo: to, realRange: to - from };
  };

// Naming the axis makes klinecharts build it again: its range fits the candles anew, a drag of the axis undone.
export const setPriceScale = (chart: Chart, scale: PriceScale) => chart.overrideYAxis({ paneId: CANDLE_PANE, name: scale, createRange: clearOfLegend(scale) });

// The share of the width left after the last candle for the order's box.
const ORDER_ROOM = 0.4;

// The last price in the middle, room after it for the order: what a small screen shows as its window opens.
export function showOrder(chart: Chart, scale: PriceScale, levels: readonly number[]): void {
  const last = chart.getDataList().at(-1)?.close;
  const width = chart.getSize(CANDLE_PANE, 'main')?.width;
  if (last === undefined || !width) return;
  // Scrolled there first: it also stops a glide a finger has just started.
  chart.scrollToRealTime();
  chart.setOffsetRightDistance(width * ORDER_ROOM);
  chart.overrideYAxis({ paneId: CANDLE_PANE, name: scale, createRange: aroundPrice(scale, last, levels) });
}

// TradingView's « Reset chart view »: the default zoom, the last candle in view, the price axis on the candles.
export function resetView(chart: Chart, scale: PriceScale): void {
  chart.setBarSpace(DEFAULT_BAR_SPACE);
  chart.scrollToRealTime();
  setPriceScale(chart, scale);
}
