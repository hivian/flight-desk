import type { Drawing, DrawingDash } from '../../../shared/schemas.ts';
import { elliottLookOf, isElliott } from './elliott.ts';
import { lineLookOf, RECT_TOOL, rectLookOf, TEXT_LINE_TOOLS, VWAP_TOOL, vwapLookOf } from './rect.ts';

// The points a tool takes: a horizontal ray saved with two (klinecharts' own, before the desk's took one) keeps its first.
const ONE_POINT_TOOLS: ReadonlySet<string> = new Set(['horizontalRayLine']);
export const pointsOf = (drawing: Drawing) => (ONE_POINT_TOOLS.has(drawing.tool) ? drawing.points.slice(0, 1) : drawing.points);

// The look a drawing was saved with, as an overlay reads it back: an Elliott wave's, a rectangle's, a line's, a VWAP's.
export const savedLookOf = (tool: string, style: Drawing['style']): { extendData?: unknown } => {
  if (isElliott(tool)) return { extendData: elliottLookOf(style) };
  if (tool === RECT_TOOL) return { extendData: rectLookOf(style) };
  if (TEXT_LINE_TOOLS.has(tool)) return { extendData: lineLookOf(style) };
  if (tool === VWAP_TOOL) return { extendData: vwapLookOf(style) };
  return {};
};

// A drawing's line, plain, dashed or dotted, as klinecharts styles an overlay: its lines and the borders of its shapes.
// A figure that sets its own style (a channel's middle line, always dashed) keeps it.
const DASH_PATTERN: Record<Exclude<DrawingDash, 'solid'>, number[]> = { dashed: [6, 4], dotted: [1.5, 3] };
// One line's style: an indicator's line, a custom draw's stroke.
export const lineDash = (dash: DrawingDash | undefined) => (!dash || dash === 'solid' ? { style: 'solid' as const } : { style: 'dashed' as const, dashedValue: DASH_PATTERN[dash] });
export const dashStyles = (dash: DrawingDash | undefined) => {
  if (!dash || dash === 'solid') return { line: { style: 'solid' as const }, polygon: { borderStyle: 'solid' as const }, rect: { borderStyle: 'solid' as const } };
  const pattern = DASH_PATTERN[dash];
  return {
    line: { style: 'dashed' as const, dashedValue: pattern },
    polygon: { borderStyle: 'dashed' as const, borderDashedValue: pattern },
    rect: { borderStyle: 'dashed' as const, borderDashedValue: pattern },
  };
};
