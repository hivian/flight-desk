import type * as KLineCharts from 'klinecharts';
import type { IndicatorFigure, IndicatorStyle, IndicatorTemplate, OverlayTemplate } from 'klinecharts';
import { describe, expect, it, vi } from 'vitest';
import type { Tokens } from '../tokens.ts';

// Each indicator's value of the day is tagged on its pane's axis by the desk (axis-tags.ts): its text in one ink, on a
// chip of the figure's colour at the last bar. Checked here for every indicator of the catalog, with its default colours
// and with each colour the trader can pick, in every state its last bar can take, in both themes: that chip, made opaque
// over the axis' night where it is not, and the text's contrast on it.
const registered = vi.hoisted(() => {
  (globalThis as { window?: unknown }).window ??= { navigator: { userAgent: 'node' } };
  return { indicators: new Map<string, IndicatorTemplate>(), overlays: new Map<string, OverlayTemplate>() };
});
vi.mock('klinecharts', async (importOriginal) => {
  const real = await importOriginal<typeof KLineCharts>();
  return {
    ...real,
    registerIndicator: (template: IndicatorTemplate) => registered.indicators.set(template.name, template),
    registerOverlay: (template: OverlayTemplate) => registered.overlays.set(template.name, template),
  };
});
const { chartOptions, lastPriceColors } = await import('./theme.ts');
const { AXIS_TAGS_OVERLAY, figureColors, registerAxisTagsOverlay } = await import('./axis-tags.ts');
const { registerCustomIndicators } = await import('./custom-indicators.ts');
const { registerVolumeBars } = await import('./volume-bars.ts');
const { createOf } = await import('./use-indicators.ts');
const { INDICATOR_NAMES, SERIES_COLORS, defaultSetting } = await import('./indicator-catalog.ts');
type IndicatorName = (typeof INDICATOR_NAMES)[number];
type IndicatorSetting = ReturnType<typeof defaultSetting>;

// The two themes' colours as styles.css writes them: the dark one in @theme, the light one over it. Read from the disk:
// Vitest hands the tests no CSS, `?raw` included, and node's modules stay out of the page's types.
const nodeFs = 'node:fs';
const { readFileSync } = (await import(/* @vite-ignore */ nodeFs)) as { readFileSync: (path: URL, encoding: 'utf8') => string };
const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
const colorsIn = (from: number) => {
  const block = css.slice(from, css.indexOf('\n}', from));
  return Object.fromEntries([...block.matchAll(/--color-([\w-]+):\s*(#[0-9a-f]{6})\b/gi)].map(([, name, hex]) => [name, hex]));
};
const dark = colorsIn(css.indexOf('@theme'));
const THEMES = {
  dark: { ...dark, font: 'B612', fontSize: 12 },
  light: { ...dark, ...colorsIn(css.indexOf(':root[data-theme="light"]')), font: 'B612', fontSize: 12 },
} as unknown as Record<'dark' | 'light', Tokens>;

type Rgba = [number, number, number, number];
const parse = (color: string): Rgba => {
  if (color === 'transparent') return [0, 0, 0, 0];
  if (color.startsWith('#')) return [1, 3, 5].map((i) => Number.parseInt(color.slice(i, i + 2), 16)).concat(1) as Rgba;
  const [r, g, b, a = 1] = color.match(/[\d.]+/g)!.map(Number);
  return [r!, g!, b!, a];
};
// The chip over the axis, whose ground is the chart's night.
const over = (color: string, ground: string) => {
  const [r, g, b, a] = parse(color);
  const [gr, gg, gb] = parse(ground);
  return [r * a + gr * (1 - a), g * a + gg * (1 - a), b * a + gb * (1 - a)];
};
const luminance = (rgb: number[]) => {
  const [r, g, b] = rgb.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const contrast = (a: number[], b: number[]) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};

// The states a last bar can be in, for the figures whose colour follows it: a histogram growing or shrinking on either
// side of zero, back to zero or flat, and the volume bars' classes on a rising or a falling candle.
const HISTOGRAM = [[0.9, 1.2], [1.2, 0.9], [-0.9, -1.2], [-1.2, -0.9], [1, 0], [0, 0]] as const;
const VOLUME = ['high', 'low', 'churn', 'normal'].flatMap((kind) => [true, false].map((up) => ({ kind, up, volume: 1000, relative: 1 })));
const lastBars = () => HISTOGRAM.flatMap(([before, now]) => VOLUME.map((bar) => ({ bar, before, now })));
// The bars of klinecharts' VOL, coloured by the candle's direction, and of AO, rising or falling, in the bars' up, down
// or neutral colour (index.esm.js).
const BUILT_IN_BARS: Partial<Record<IndicatorName, ('upColor' | 'downColor' | 'noChangeColor')[]>> = { VOL: ['upColor', 'downColor', 'noChangeColor'], AO: ['upColor', 'downColor'] };

type Tag = { figure: string; color: string };
// The indicator as the chart holds it, at each state its last bar can take: its figures (klinecharts keeps the
// templates of its own indicators private: a line per colour, and the bars of VOL and AO), its styles and extendData
// as the desk sets them, its two last results.
function indicatorsOf(name: IndicatorName, setting: IndicatorSetting, t: Tokens) {
  const create = createOf(setting, { collapse: true, up: false, down: false }, t, 'AIR', '1D');
  const template = registered.indicators.get(name);
  const figures = template?.figures ?? [...setting.colors.map((_, i) => ({ key: `line${i}`, type: 'line' })), ...(BUILT_IN_BARS[name] ?? []).map((key) => ({ key, type: 'bar' }))];
  const keys = (figures as IndicatorFigure[]).map((figure) => figure.key);
  const row = (bar: object, value: number) => ({ ...bar, ...Object.fromEntries(keys.map((key) => [key, value])) });
  return lastBars().map(({ bar, before, now }) => ({
    name,
    figures,
    calcParams: create.calcParams,
    styles: create.styles,
    extendData: create.extendData,
    visible: create.visible ?? true,
    precision: 2,
    shouldFormatBigNumber: false,
    result: [row(bar, before), row(bar, now)],
  }));
}
// klinecharts' own defaults for a figure by its type: the theme's.
const defaultsOf = (t: Tokens) => chartOptions(t).styles.indicator as IndicatorStyle;

// The colours an indicator's tags can take: each figure's at its last bar, in every state (axis-tags.ts, figureColors).
// A line unticked is transparent, and tagged nowhere.
function tagsOf(name: IndicatorName, colors: 'defaults' | (typeof SERIES_COLORS)[number], t: Tokens): Tag[] {
  const setting = defaultSetting(name);
  const picked = { ...setting, colors: colors === 'defaults' ? setting.colors : setting.colors.map(() => colors) };
  return indicatorsOf(name, picked, t).flatMap((indicator) =>
    figureColors(indicator as never, defaultsOf(t), 1, {} as never).flatMap(({ key, color }) => (color === 'transparent' ? [] : [{ figure: key, color }])),
  );
}

// The axis tags overlay asked for its figures on a chart holding these indicators, with prices 0 to 400 on a 400 px axis.
function axisTags(indicators: object[], t: Tokens, paneId = 'pane') {
  const chart = {
    getDataList: () => [{ close: 100 }, { close: 101 }],
    getStyles: () => ({ indicator: defaultsOf(t), yAxis: { tickText: { size: t.fontSize } } }),
    getIndicators: () => indicators,
    getBarSpace: () => ({}),
    getSymbol: () => ({ pricePrecision: 2 }),
    getOverlays: () => [],
    getDecimalFold: () => ({ format: String }),
    getThousandsSeparator: () => ({ format: String }),
  };
  const yAxis = {
    convertToPixel: (value: number) => 400 - value,
    getTicks: () => [],
    getRange: () => ({}),
    valueToRealValue: (v: number) => v,
    realValueToDisplayValue: (v: number) => v,
    displayValueToText: (v: number, precision: number) => v.toFixed(precision),
  };
  const bounding = { width: 80, height: 400, left: 0, top: 0, right: 0, bottom: 0 };
  const figures = (registered.overlays.get(AXIS_TAGS_OVERLAY)!.createYAxisFigures as unknown as (a: unknown) => { type: string; styles: { color: string; backgroundColor: string } }[])({
    chart,
    yAxis,
    bounding,
    overlay: { paneId, extendData: { tokens: t } },
  });
  return figures.filter((figure) => figure.type === 'text').map((figure) => ({ ink: figure.styles.color, fill: figure.styles.backgroundColor }));
}

describe("the indicators' value tags on the axis", () => {
  const register = (t: Tokens) => {
    registered.indicators.clear();
    registerCustomIndicators(t);
    registerVolumeBars(t);
    registerAxisTagsOverlay();
  };

  for (const [theme, t] of Object.entries(THEMES)) {
    it(`reads at 4.5:1 at least on every indicator, every colour and every last bar, in the ${theme} theme`, () => {
      register(t);
      // The ink the overlay writes every indicator's tag in.
      const inks = new Set(axisTags(indicatorsOf('RSI', defaultSetting('RSI'), t), t).map((tag) => tag.ink));
      expect(inks.size).toBe(1);
      const ink = parse([...inks][0]!).slice(0, 3);
      const failures: string[] = [];
      let tags = 0;
      for (const name of INDICATOR_NAMES) {
        for (const colors of ['defaults', ...SERIES_COLORS] as const) {
          for (const tag of tagsOf(name, colors, t)) {
            tags++;
            const ratio = contrast(ink, over(tag.color, t.night));
            if (ratio < 4.5) failures.push(`${name} ${tag.figure} (${colors}) ${tag.color}: ${ratio.toFixed(2)}`);
          }
        }
      }
      expect(tags).toBeGreaterThan(1000);
      expect([...new Set(failures)]).toEqual([]);
    });
  }

  it('reads the last price on its grey at 4.5:1 at least, in both themes', () => {
    for (const t of Object.values(THEMES)) {
      register(t);
      const [last] = axisTags([], t, 'candle_pane');
      expect(last).toEqual({ fill: lastPriceColors(t).fill, ink: lastPriceColors(t).ink });
      expect(contrast(parse(last!.ink), parse(last!.fill))).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('tags no line unticked, and nothing of a pane folded: no transparent chip left on the axis', () => {
    for (const t of Object.values(THEMES)) {
      register(t);
      for (const name of INDICATOR_NAMES) {
        const setting = defaultSetting(name);
        expect(axisTags(indicatorsOf(name, { ...setting, collapsed: true }, t), t), name).toEqual([]);
        const unticked = axisTags(indicatorsOf(name, { ...setting, hiddenLines: setting.colors.map((_, i) => i) }, t), t);
        expect(unticked.filter((tag) => parse(tag.fill)[3] === 0), name).toEqual([]);
      }
    }
  });

  it("tags an Elliott Wave Oscillator or MACD bar on its sign's full ink, shrinking (0.90 after 1.20) as growing", () => {
    for (const t of Object.values(THEMES)) {
      register(t);
      const inks = (name: IndicatorName, key: string) => new Set(tagsOf(name, 'defaults', t).filter((tag) => tag.figure === key).map((tag) => tag.color));
      expect(inks('EWO', 'ewo')).toEqual(new Set([t['good-ink'], t['critical-ink'], t.muted]));
      expect(inks('MACD', 'macd')).toEqual(new Set([t['good-ink'], t['critical-ink'], t.muted]));
    }
  });
});
