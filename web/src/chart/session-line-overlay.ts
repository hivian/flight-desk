import { registerOverlay } from 'klinecharts';
import { SESSION_LINE_OVERLAY, type SessionLineData } from './session-line.ts';
import { LABEL_INSET, tagFigure, tagHeight, tagWidth } from './theme.ts';

// Between the session's tag and the last price's when they would overlap.
const TAG_GAP = 1;

const DASH = [2, 3];

// The last price's dashed line in the quieter grey, its session on a chip at its end and its price tagged on the
// axis like the last price's: a second last price, outside the bars.
export function registerSessionLineOverlay(): void {
  registerOverlay<SessionLineData>({
    name: SESSION_LINE_OVERLAY,
    totalStep: 2,
    lock: true,
    needDefaultPointFigure: false,
    needDefaultXAxisFigure: false,
    needDefaultYAxisFigure: false,
    createPointFigures: ({ coordinates, bounding, overlay }) => {
      const data = overlay.extendData;
      const y = coordinates[0]?.y;
      if (!data || y === undefined || y < 0 || y > bounding.height) return [];
      const t = data.tokens;
      return [
        {
          type: 'line',
          ignoreEvent: true,
          attrs: { coordinates: [{ x: 0, y }, { x: bounding.width, y }] },
          styles: { style: 'dashed', dashedValue: DASH, color: t.muted, size: 1 },
        },
        tagFigure(bounding.width - LABEL_INSET - tagWidth(data.tag, t), y, data.tag, { fill: t.muted, ink: t.night }, t),
      ];
    },
    // Its tag steps over the last price's own, above or below it, when the two prices sit within a tag of each other.
    createYAxisFigures: ({ chart, yAxis, coordinates, bounding, overlay }) => {
      const data = overlay.extendData;
      const y = coordinates[0]?.y;
      if (!data || y === undefined) return [];
      const t = data.tokens;
      const height = tagHeight(t) + TAG_GAP;
      const lastClose = chart.getDataList().at(-1)?.close;
      const lastY = lastClose === undefined ? undefined : yAxis?.convertToPixel(lastClose);
      const stacked = lastY !== undefined && Math.abs(lastY - y) < height ? (y <= lastY ? lastY - height : lastY + height) : y;
      const tagY = Math.min(Math.max(stacked, height / 2), bounding.height - height / 2);
      return [tagFigure(0, tagY, data.priceText, { fill: t.muted, ink: t.night }, t)];
    },
  });
}
