import { registerOverlay, utils, type Chart, type OverlayFigure, type XAxis, type YAxis } from 'klinecharts';
import type { Tokens } from '../tokens.ts';
import { tagFigure, tagHeight, tagWidth } from './theme.ts';

export const FILL_MARK_OVERLAY = 'fillMark';
// The orders of a bar on one side, where the position bought or sold: an arrow on the candle's edge at each execution
// price (the buys from the left, the sales from the right), and their labels stacked from the bar, under its low for
// the buys, over its high for the sales, clear of the candle and of the price lines.
export type FillMarkData = { buy: boolean; orders: { price: number; text: string }[]; tokens: Tokens };
const ARROW = { length: 6, half: 4 };
const GAP = 6;
const STACK = 2;
const LABEL_WEIGHT = 600;
// klinecharts writes the price of the highest bar in view 7 px over its wick (the lowest's under it), its text 5 px and
// its offset aside, on the side away from the nearer edge.
const PRICE_MARK = { rise: 7, aside: 5 };

type Box = { left: number; right: number; top: number; bottom: number };
const overlaps = (a: Box, b: Box) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

// Where klinecharts wrote the price of the highest bar in view, over the sales' side, or of the lowest, under the buys'.
function priceMarkBox(chart: Chart, xAxis: XAxis, yAxis: YAxis, width: number, buy: boolean): Box | null {
  const marks = chart.getStyles().candle.priceMark;
  const mark = buy ? marks.low : marks.high;
  if (!marks.show || !mark.show) return null;
  const bars = chart.getDataList();
  const { realFrom, realTo } = chart.getVisibleRange();
  let found = -1;
  // The first of equal extremes, as klinecharts picks it.
  for (let i = Math.max(0, realFrom); i < Math.min(realTo, bars.length); i++) {
    if (found < 0 || (buy ? bars[i]!.low < bars[found]!.low : bars[i]!.high > bars[found]!.high)) found = i;
  }
  if (found < 0) return null;
  const price = buy ? bars[found]!.low : bars[found]!.high;
  const x = xAxis.convertToPixel(found);
  const y = yAxis.convertToPixel(price) + (buy ? PRICE_MARK.rise : -PRICE_MARK.rise);
  const reach = PRICE_MARK.aside + mark.textOffset + utils.calcTextWidth(price.toFixed(chart.getSymbol()?.pricePrecision ?? 2), mark.textSize, mark.textWeight, mark.textFamily);
  const left = x > width / 2;
  return { left: left ? x - reach : x, right: left ? x : x + reach, top: y - mark.textSize / 2, bottom: y + mark.textSize / 2 };
}

export function registerFillMarkOverlay(): void {
  registerOverlay<FillMarkData>({
    name: FILL_MARK_OVERLAY,
    totalStep: 2,
    lock: true,
    needDefaultPointFigure: false,
    needDefaultXAxisFigure: false,
    needDefaultYAxisFigure: false,
    createPointFigures: ({ chart, coordinates, bounding, xAxis, yAxis, overlay }) => {
      const data = overlay.extendData;
      const at = coordinates[0];
      const timestamp = overlay.points[0]?.timestamp;
      if (!data || !at || !xAxis || !yAxis || at.x < 0 || at.x > bounding.width) return [];
      // Read as drawn, not as set: the bar of the day still moves.
      const bar = chart.getDataList().findLast((candle) => candle.timestamp === timestamp);
      if (!bar) return [];
      const from = yAxis.convertToPixel(data.buy ? bar.low : bar.high);
      const t = data.tokens;
      const color = data.buy ? t.good : t.critical;
      const ink = data.buy ? t['good-ink'] : t['critical-ink'];
      // The arrow's tip touches the candle's body: from its left for a buy, its right for a sale.
      const side = data.buy ? -1 : 1;
      const tip = at.x + side * (chart.getBarSpace().halfGapBar + 1);
      const back = tip + side * ARROW.length;
      const step = tagHeight(t) + STACK;
      const way = data.buy ? 1 : -1;
      // The labels' stack from the bar, moved past the extreme's price when one of them would cover it.
      const mark = priceMarkBox(chart, xAxis, yAxis, bounding.width, data.buy);
      const edge = (index: number) => from + way * (GAP + index * step);
      const boxOf = (text: string, index: number): Box => {
        const half = tagWidth(text, t) / 2;
        const near = edge(index);
        return { left: at.x - half, right: at.x + half, top: data.buy ? near : near - tagHeight(t), bottom: data.buy ? near + tagHeight(t) : near };
      };
      const shift = mark && data.orders.some(({ text }, index) => overlaps(boxOf(text, index), mark)) ? (data.buy ? mark.bottom + STACK - edge(0) : mark.top - STACK - edge(0)) : 0;
      return data.orders.flatMap(({ price, text }, index): OverlayFigure[] => {
        const y = yAxis.convertToPixel(price);
        return [
          {
            type: 'polygon',
            attrs: { coordinates: [{ x: tip, y }, { x: back, y: y - ARROW.half }, { x: back, y: y + ARROW.half }] },
            styles: { style: 'fill', color },
            ignoreEvent: true,
          },
          tagFigure(at.x, edge(index) + shift, text, { fill: t.raised, ink, border: color }, t, {
            align: 'center',
            baseline: data.buy ? 'top' : 'bottom',
            weight: LABEL_WEIGHT,
          }),
        ];
      });
    },
  });
}
