import { defaultColors, defaultSetting, entryOf, LEVEL_COLOR, type IndicatorName, type IndicatorSetting } from './indicator-catalog.ts';
import { VOLUME_PALETTE } from '../../../shared/volume-classes.ts';

// The version of the stored chart settings. Each change of the indicators' default colours raises it, and a setting
// left on the colours of its time takes the new ones; the colours the trader chose are kept.
export const VERSION = 15;

// The order of the series hues before series-2 went last.
const SERIES_COLORS_V9 = ['series-1', 'series-2', 'series-3', 'series-4', 'series-5', 'ink-2'];
// The defaults before the colours went by role: given explicitly, or else the old hue order by line.
const EXPLICIT_COLORS_V9: Partial<Record<IndicatorName, string[]>> = {
  VWAP: ['series-4'],
  FRACTALS: ['series-1', 'series-2'],
  BOLL: ['series-2', 'series-1', 'series-2'],
};
// Bollinger and the volume profile in teal, before they took the oscillators' ink and copper.
const CHARTER_V11: Partial<Record<IndicatorName, string>> = {
  BOLL: ['series-4', 'series-1', 'series-4'].join(),
  VRVP: ['series-4', 'series-4', 'series-1'].join(),
};
// The operating margin in copper and the share count in white, as the EV/EBITDA and the revenue growth were.
const FUNDAMENTALS_V13: Partial<Record<IndicatorName, string>> = { OPM: 'series-1', SHARES: 'series-5' };
// The volume profile in the oscillators' ink and copper; the opens in sky blue and teal (the four before were added later).
const OPENS_V14 = ['ink-2', 'series-3', 'series-4', 'series-5'];
const DEFAULTS_V14: Partial<Record<IndicatorName, string[]>> = { VRVP: ['series-5', 'series-5', 'series-1'], DWMYO: [...OPENS_V14, ...OPENS_V14] };
const PROFILE_DEFAULTS_V7 = [
  ['volume-up', 'volume-down', 'series-1'],
  ['series-2', 'series-1', 'series-3'],
  ['series-4', 'series-2', 'series-1'],
].map(String);
const RSI_COLORS_V4 = ['series-2', 'series-4'];
const LEVEL_COLOR_V4 = 'ink-2';
const VOLUME_PALETTE_V2 = ['#43c065', '#d4473f', '#e2b23f', '#7393ff', '#a65fd0', '#9aa5b1', '#5f6b79'];
const VOLUME_PALETTE_V3 = ['#23ac74', '#cb4644', '#e1b850', '#5e93e1', '#884da9', '#67696c', '#4b4e52'];
const VOLUME_PALETTE_V8 = ['#23ac74', '#cb4644', '#e1b850', '#5e93e1', '#884da9', 'volume-up', 'volume-down'];
// Churn was violet, now the ECAM's white: on white candles it would vanish, so it takes the sky blue.
const VOLUME_PALETTE_V10 = ['series-4', 'series-1', 'level', 'series-5', 'series-5', 'volume-up', 'volume-down'];
// Heavy falling volume was copper, now red.
const VOLUME_PALETTE_V12 = ['series-4', 'series-1', 'level', 'series-3', 'series-3', 'volume-up', 'volume-down'];

const repaint = (s: IndicatorSetting, old: readonly string[]): IndicatorSetting => ({
  ...s,
  colors: s.colors.map((c, i) => (c === old[i] ? VOLUME_PALETTE[i]! : c)),
});

type Migration = { below: number; migrate: (setting: IndicatorSetting, version: number) => IndicatorSetting };

// In order; a setting stored under a version below `below` goes through it.
const MIGRATIONS: Migration[] = [
  // 3: the Graphite palette; 4: the volume bars' greys follow the theme; 9: the bars in the chart's own hues;
  // 11: churn in sky blue rather than the ECAM's white; 13: heavy falling volume in red. Each from the palette of its time.
  {
    below: 13,
    migrate: (s, version) =>
      s.name !== 'VOLB'
        ? s
        : repaint(
            s,
            version < 3 ? VOLUME_PALETTE_V2 : version < 4 ? VOLUME_PALETTE_V3 : version < 9 ? VOLUME_PALETTE_V8 : version < 11 ? VOLUME_PALETTE_V10 : VOLUME_PALETTE_V12,
          ),
  },
  // 5: TradingView's RSI; its old default colours and the levels on the old grey take the new ones.
  {
    below: 5,
    migrate: (s) => {
      const colors = s.name === 'RSI' && s.colors.join() === RSI_COLORS_V4.join() ? defaultSetting('RSI').colors : s.colors;
      const levels = s.levels?.map((level) => (level.color === LEVEL_COLOR_V4 ? { ...level, color: LEVEL_COLOR } : level));
      return { ...s, colors, ...(levels ? { levels } : {}) };
    },
  },
  // 6 to 8: the volume profile coloured, then in one hue.
  { below: 8, migrate: (s) => (s.name === 'VRVP' && PROFILE_DEFAULTS_V7.includes(s.colors.join()) ? { ...s, colors: defaultSetting('VRVP').colors } : s) },
  // 10: the colours by role, the moving averages by horizon.
  {
    below: 10,
    migrate: (s) => {
      const old = EXPLICIT_COLORS_V9[s.name] ?? s.colors.map((_, i) => SERIES_COLORS_V9[i]);
      return s.colors.join() === old.join() ? { ...s, colors: defaultColors(entryOf(s.name), s.params) } : s;
    },
  },
  // 12: Bollinger and the volume profile out of teal.
  { below: 12, migrate: (s) => (s.colors.join() === CHARTER_V11[s.name] ? { ...s, colors: defaultSetting(s.name).colors } : s) },
  // 14: the operating margin in yellow and the share count in grey, each fundamental in a hue of its own.
  { below: 14, migrate: (s) => (s.colors.join() === FUNDAMENTALS_V13[s.name] ? { ...s, colors: defaultSetting(s.name).colors } : s) },
  // 15: the volume profile in blue and gold, the week's and the month's opens in blue and violet.
  {
    below: 15,
    migrate: (s) => {
      const old = DEFAULTS_V14[s.name];
      return old && s.colors.every((color, i) => color === old[i]) ? { ...s, colors: defaultSetting(s.name).colors } : s;
    },
  },
];

export const migrateIndicator = (setting: IndicatorSetting, version: number): IndicatorSetting =>
  MIGRATIONS.reduce((s, { below, migrate }) => (version < below ? migrate(s, version) : s), setting);
