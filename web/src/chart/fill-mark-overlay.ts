import { registerOverlay, type OverlayFigure } from 'klinecharts';
import type { Tokens } from '../tokens.ts';
import { tagFigure, tagHeight } from './theme.ts';

export const FILL_MARK_OVERLAY = 'fillMark';
// The orders of a bar on one side, where the position bought or sold: an arrow on the candle's edge at each execution
// price (the buys from the left, the sales from the right), and their labels stacked from the bar, under its low for
// the buys, over its high for the sales, clear of the candle and of the price lines.
export type FillMarkData = { buy: boolean; orders: { price: number; text: string }[]; tokens: Tokens };
const ARROW = { length: 6, half: 4 };
const GAP = 6;
const STACK = 2;
const LABEL_WEIGHT = 600;

export function registerFillMarkOverlay(): void {
  registerOverlay<FillMarkData>({
    name: FILL_MARK_OVERLAY,
    totalStep: 2,
    lock: true,
    needDefaultPointFigure: false,
    needDefaultXAxisFigure: false,
    needDefaultYAxisFigure: false,
    createPointFigures: ({ chart, coordinates, bounding, yAxis, overlay }) => {
      const data = overlay.extendData;
      const at = coordinates[0];
      const timestamp = overlay.points[0]?.timestamp;
      if (!data || !at || !yAxis || at.x < 0 || at.x > bounding.width) return [];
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
      return data.orders.flatMap(({ price, text }, index): OverlayFigure[] => {
        const y = yAxis.convertToPixel(price);
        return [
          {
            type: 'polygon',
            attrs: { coordinates: [{ x: tip, y }, { x: back, y: y - ARROW.half }, { x: back, y: y + ARROW.half }] },
            styles: { style: 'fill', color },
            ignoreEvent: true,
          },
          tagFigure(at.x, from + way * (GAP + index * step), text, { fill: t.raised, ink, border: color }, t, {
            align: 'center',
            baseline: data.buy ? 'top' : 'bottom',
            weight: LABEL_WEIGHT,
          }),
        ];
      });
    },
  });
}
