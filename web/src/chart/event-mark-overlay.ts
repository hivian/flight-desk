import { registerOverlay } from 'klinecharts';
import type { Tokens } from '../tokens.ts';
import { tagFigure } from './theme.ts';

export const EVENT_MARK_OVERLAY = 'eventMark';
// A company's dated event on the chart: a report (beaten or missed), an ex-dividend, a split; a letter on a chip at
// the foot of the candles, where it reads without covering them.
export type EventMarkData = { text: string; tone: 'good' | 'critical' | 'muted'; tokens: Tokens };
const FOOT = 4;

export function registerEventMarkOverlay(): void {
  registerOverlay<EventMarkData>({
    name: EVENT_MARK_OVERLAY,
    totalStep: 2,
    lock: true,
    needDefaultPointFigure: false,
    needDefaultXAxisFigure: false,
    needDefaultYAxisFigure: false,
    createPointFigures: ({ coordinates, bounding, overlay }) => {
      const data = overlay.extendData;
      const x = coordinates[0]?.x;
      if (!data || x === undefined || x < 0 || x > bounding.width) return [];
      const t = data.tokens;
      const colors = data.tone === 'muted' ? { fill: t.raised, ink: t['ink-2'], border: t.rule } : { fill: t[data.tone], ink: t[data.tone === 'good' ? 'on-fill' : 'on-critical'] };
      return [{ ...tagFigure(x, bounding.height - FOOT, data.text, colors, t, { align: 'center', baseline: 'bottom' }), ignoreEvent: true }];
    },
  });
}
