import type { z } from 'zod';
import { ElliottStyle, type DrawingTool } from '../../../shared/schemas.ts';
import { ColorChoiceSchema } from './indicator-catalog.ts';
import { msg, translated } from '../../../shared/i18n.ts';

// Elliott's waves as TradingView draws them: the path through each turn, each turn named after its wave (the origin
// left bare), above a top and below a bottom.
export const ELLIOTT_WAVES = {
  elliottImpulse: ['1', '2', '3', '4', '5'],
  elliottCorrection: ['A', 'B', 'C'],
  elliottTriangle: ['A', 'B', 'C', 'D', 'E'],
  elliottCombo: ['W', 'X', 'Y'],
  elliottTripleCombo: ['W', 'X', 'Y', 'X', 'Z'],
} as const satisfies Partial<Record<DrawingTool, readonly string[]>>;
export const isElliott = (tool: string) => Object.hasOwn(ELLIOTT_WAVES, tool);

// A wave's look, its colour one the palette offers; what a new wave takes is the last one validated.
export const ElliottLook = ElliottStyle.extend({ color: ColorChoiceSchema });
export type ElliottLook = z.infer<typeof ElliottLook>;
export type ElliottDegree = ElliottLook['degree'];
export const DEFAULT_ELLIOTT: ElliottLook = { degree: 'intermediate', color: 'series-4', width: 1, line: true };
export const ELLIOTT_WIDTHS = [1, 2, 3] as const;
export const elliottLookOf = (extendData: unknown): ElliottLook => {
  const parsed = ElliottLook.safeParse(extendData);
  return parsed.success ? parsed.data : DEFAULT_ELLIOTT;
};

export const DEGREE_NAME: Record<ElliottDegree, string> = translated({
  grandSupercycle: msg('Grand supercycle'),
  supercycle: msg('Supercycle'),
  cycle: msg('Cycle'),
  primary: msg('Primaire'),
  intermediate: msg('Intermédiaire'),
  minor: msg('Mineur'),
  minute: msg('Minute'),
  minuette: msg('Minuette'),
  subminuette: msg('Sous-minuette'),
});

// Frost and Prechter's notation, a degree told from the next by its turns' names: motive waves in roman numerals, in
// digits or circled, corrective ones in letters; Minute's circled numerals written ((i)), as Elliott Wave International does.
type Form = 'ROMAN' | 'circled' | 'digit' | 'roman';
const NOTATION: Record<ElliottDegree, [Form, string, string]> = {
  grandSupercycle: ['ROMAN', '[', ']'],
  supercycle: ['ROMAN', '(', ')'],
  cycle: ['ROMAN', '', ''],
  primary: ['circled', '', ''],
  intermediate: ['digit', '(', ')'],
  minor: ['digit', '', ''],
  minute: ['roman', '((', '))'],
  minuette: ['roman', '(', ')'],
  subminuette: ['roman', '', ''],
};
const ROMAN = ['', 'i', 'ii', 'iii', 'iv', 'v'];
const CIRCLED_ONE = 0x2460;
const CIRCLED_A = 0x24b6;
const A = 'A'.charCodeAt(0);

// A turn's name at a degree: '3' is III, ③, (3), iii…, 'B' is b, Ⓑ, (B)…
export function elliottLabel(degree: ElliottDegree, turn: string): string {
  const [form, open, close] = NOTATION[degree];
  const wave = Number(turn);
  const motive = Number.isInteger(wave);
  const name =
    form === 'circled'
      ? String.fromCodePoint(motive ? CIRCLED_ONE + wave - 1 : CIRCLED_A + turn.charCodeAt(0) - A)
      : form === 'digit'
        ? turn
        : motive
          ? form === 'ROMAN'
            ? ROMAN[wave]!.toUpperCase()
            : ROMAN[wave]!
          : turn.toLowerCase();
  return `${open}${name}${close}`;
}

// A turn a wave names on the chart: the wave, its degree, the bar, the height on screen, and whether the name stands
// above a top or below a bottom.
export type NamedTurn = { id: string; degree: ElliottDegree; timestamp: number; y: number; top: boolean };
// The degrees from the largest down, as DEGREE_NAME lists them.
const RANK = new Map(Object.keys(DEGREE_NAME).map((degree, i) => [degree, i]));

// How many names come between a turn and its own, when waves of several degrees share it: the others named at the same
// bar, on the same side and near on screen, of a smaller degree (or of the same degree, drawn before). The smallest
// degree's name sits next to its turn and each larger one a line further out, as on TradingView, rather than all on
// top of one another.
export function namesBefore(turn: NamedTurn, others: readonly NamedTurn[], reach: number): number {
  const rank = RANK.get(turn.degree)!;
  return others.filter((other) => {
    if (other.id === turn.id || other.timestamp !== turn.timestamp || other.top !== turn.top || Math.abs(other.y - turn.y) > reach) return false;
    const otherRank = RANK.get(other.degree)!;
    return otherRank > rank || (otherRank === rank && other.id < turn.id);
  }).length;
}
