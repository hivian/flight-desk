import { registerOverlay, type Overlay } from 'klinecharts';
import type { AxisTag } from './axis-tags.ts';
import { SESSION_LINE_OVERLAY, type SessionLineData } from './session-line.ts';
import { LABEL_INSET, tagFigure, tagWidth } from './theme.ts';

const DASH = [2, 3];

// Its price on the axis like the last price's, stacked with the pane's other tags (axis-tags.ts).
export function sessionLineAxisTags(overlay: Overlay): AxisTag[] {
  const data = overlay.extendData as SessionLineData | undefined;
  const value = overlay.points[0]?.value;
  return data && value !== undefined ? [{ value, text: data.priceText, colors: { fill: data.tokens.muted, ink: data.tokens.night } }] : [];
}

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
  });
}
