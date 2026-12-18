import { z } from 'zod';
import { DRAWING_EXTENDS } from '../../../shared/schemas.ts';
import { ColorChoiceSchema } from './indicator-catalog.ts';
import { msg, translated } from '../../../shared/i18n.ts';

// The Fibonacci tools' settings, one set per tool, kept with the chart's preferences: TradingView's levels and colours,
// readable on both themes, each level shown or hidden and editable.

export const FIB_RETRACEMENT = 'fibRetracement';
export const FIB_EXTENSION = 'fibExtension';
export type FibKind = 'retracement' | 'extension';
export const fibKindOf = (tool: string): FibKind | null => (tool === FIB_RETRACEMENT ? 'retracement' : tool === FIB_EXTENSION ? 'extension' : null);

export const FIB_EXTENDS = DRAWING_EXTENDS;
export const EXTEND_LABEL: Record<(typeof DRAWING_EXTENDS)[number], string> = translated({ none: msg('Non'), right: msg('À droite'), left: msg('À gauche'), both: msg('Des deux côtés') });
export const FIB_WIDTHS = [1, 1.5, 2] as const;

const FibLevel = z.object({ value: z.number().finite(), color: ColorChoiceSchema, visible: z.boolean() });
type FibLevel = z.infer<typeof FibLevel>;
export const FibStyle = z.object({
  levels: z.array(FibLevel).min(1).max(24),
  extend: z.enum(FIB_EXTENDS),
  fill: z.boolean(),
  prices: z.boolean(),
  ratios: z.boolean(),
  width: z.number().min(0.5).max(4),
});
export type FibStyle = z.infer<typeof FibStyle>;

const level = (value: number, color: `#${string}`, visible = true): FibLevel => ({ value, color, visible });
const GREY = '#787b86';
const style = (levels: FibLevel[]): FibStyle => ({ levels, extend: 'none', fill: true, prices: true, ratios: true, width: 1 });

export const DEFAULT_FIB: Record<FibKind, FibStyle> = {
  retracement: style([
    level(0, GREY),
    level(0.236, '#f23645'),
    level(0.382, '#ff9800'),
    level(0.5, '#4caf50'),
    level(0.618, '#089981'),
    level(0.786, '#00bcd4'),
    level(1, GREY),
    level(1.618, '#2962ff'),
    level(2.618, '#f23645', false),
    level(3.618, '#9c27b0', false),
    level(4.236, '#e91e63', false),
  ]),
  extension: style([
    level(0, GREY),
    level(0.382, '#ff9800'),
    level(0.618, '#089981'),
    level(1, GREY),
    level(1.272, '#00bcd4'),
    level(1.618, '#2962ff'),
    level(2, '#4caf50'),
    level(2.618, '#f23645'),
    level(3.618, '#9c27b0', false),
  ]),
};

export const FibSettings = z.object({ retracement: FibStyle, extension: FibStyle });
export type FibSettings = z.infer<typeof FibSettings>;

// A retracement runs from A, the start of the move, to B, its end: 0 at B, 1 back at A.
// On a logarithmic scale the levels split the move in ratio, not in price, so they sit where the eye expects them: half
// of a move from 10 to 40 is 20, not 25. A price at or under zero has no logarithm: the levels stay in price then.
const logged = (prices: readonly number[], log: boolean) => log && prices.every((p) => p > 0);
export const retracementPrice = (a: number, b: number, ratio: number, log = false) =>
  logged([a, b], log) ? Math.exp(Math.log(b) + (Math.log(a) - Math.log(b)) * ratio) : b + (a - b) * ratio;
// A trend-based extension projects the move from A to B from C, the end of the pullback: 0 at C, 1 one move further.
export const extensionPrice = (a: number, b: number, c: number, ratio: number, log = false) =>
  logged([a, b, c], log) ? c * Math.exp((Math.log(b) - Math.log(a)) * ratio) : c + (b - a) * ratio;

// The levels' horizontal span: between the drawing's own points, prolonged to an edge of the pane when asked.
export function fibSpan(from: number, to: number, width: number, extend: FibStyle['extend']): { left: number; right: number } {
  const left = Math.min(from, to);
  const right = Math.max(from, to);
  return {
    left: extend === 'left' || extend === 'both' ? 0 : left,
    right: extend === 'right' || extend === 'both' ? width : right,
  };
}
