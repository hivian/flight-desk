const COLOR_TOKENS = [
  'night',
  'panel',
  'raised',
  'rule',
  'ink',
  'ink-2',
  'muted',
  'set',
  'on-set',
  'good',
  'warning',
  'critical',
  // The good and critical inks: the MACD histogram's bars, read on the panel where the fills would not.
  'good-ink',
  'critical-ink',
  'on-fill',
  'on-critical',
  'candle-up',
  'candle-down',
  'candle-up-line',
  'candle-down-line',
  'level',
  'series-1',
  'series-2',
  'series-3',
  'series-4',
  'series-5',
  'series-6',
  'volume-up',
  'volume-down',
  'profile',
  'profile-poc',
  'open-week',
  'open-month',
] as const;

const HEX_COLOR = /^#[0-9a-f]{6}$/i;
// The production build minifies #ffffff into #fff.
const SHORT_HEX = /^#[0-9a-f]{3}$/i;
const longHex = (value: string) => (SHORT_HEX.test(value) ? `#${value.slice(1).split('').map((digit) => digit + digit).join('')}` : value);

export type ColorToken = (typeof COLOR_TOKENS)[number];
export type Tokens = Record<ColorToken, string> & { font: string; fontSize: number };

export function readTokens(): Tokens {
  const css = getComputedStyle(document.documentElement);
  const read = (name: string) => {
    const value = css.getPropertyValue(name).trim();
    if (!value) throw new Error(`Token CSS manquant : ${name}`);
    return value;
  };
  const color = (name: ColorToken) => {
    const value = longHex(read(`--color-${name}`));
    if (!HEX_COLOR.test(value)) throw new Error(`Token --color-${name} attendu au format #rrggbb, reçu ${value}`);
    return value;
  };
  const colors = Object.fromEntries(COLOR_TOKENS.map((name) => [name, color(name)])) as Record<ColorToken, string>;
  // The chart writes figures (its scales, its readouts): in the figures' face.
  return { ...colors, font: read('--font-figure'), fontSize: Number.parseFloat(read('--text-2xs')) };
}

export const cssVar = (name: ColorToken) => `var(--color-${name})`;

// A histogram's bar: full while it gains strength, dimmed as it loses it. Its border, never drawn, keeps the full colour
// for the value's tag on the axis (axis-tags.ts), where a dimmed one sank.
const FADED_BAR = 0.65;
export const barStyle = (color: string, faded: boolean) => ({ color: faded && color.startsWith('#') ? withAlpha(color, FADED_BAR) : color, borderColor: color });

export function withAlpha(hex: string, alpha: number): string {
  const value = Number.parseInt(hex.slice(1), 16);
  return `rgba(${(value >> 16) & 255}, ${(value >> 8) & 255}, ${value & 255}, ${alpha})`;
}
