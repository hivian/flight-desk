import { LineStyle, RectStyle, VwapStyle, type DrawingTool } from '../../../shared/schemas.ts';

// The rectangle's own look: prolonged or not, a text in it; a new one takes the last validated, without its text.
export const RECT_TOOL = 'rect';
export type RectLook = RectStyle;
export const DEFAULT_RECT: RectLook = { extend: 'none', text: '', textAlign: 'center', textBaseline: 'middle' };
export const rectLookOf = (extendData: unknown): RectLook => {
  const parsed = RectStyle.safeParse(extendData);
  return parsed.success ? parsed.data : DEFAULT_RECT;
};

// The lines that take a text, as TradingView's: a new one takes where the last text was placed, never the text itself.
export const TEXT_LINE_TOOLS: ReadonlySet<string> = new Set<DrawingTool>([
  'segment',
  'rayLine',
  'straightLine',
  'arrow',
  'horizontalStraightLine',
  'horizontalRayLine',
  'horizontalSegment',
  'verticalStraightLine',
]);
export type LineLook = LineStyle;
export const DEFAULT_LINE: LineLook = { text: '', textAlign: 'center', textPosition: 'above' };
export const lineLookOf = (extendData: unknown): LineLook => {
  const parsed = LineStyle.safeParse(extendData);
  return parsed.success ? parsed.data : DEFAULT_LINE;
};

// The anchored VWAP's bands, at one and two deviations; a new one takes the last validated.
export const VWAP_TOOL = 'anchoredVwap';
export type VwapLook = VwapStyle;
export const DEFAULT_VWAP: VwapLook = { bands: [] };
export const vwapLookOf = (extendData: unknown): VwapLook => {
  const parsed = VwapStyle.safeParse(extendData);
  return parsed.success ? parsed.data : DEFAULT_VWAP;
};
