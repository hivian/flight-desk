import type * as KLineCharts from 'klinecharts';
import type { IndicatorFigure, IndicatorStyle, IndicatorTemplate } from 'klinecharts';
import { describe, expect, it, vi } from 'vitest';
import type { Tokens } from '../tokens.ts';

// Each indicator's value of the day is tagged on its pane's axis by klinecharts (IndicatorLastValueView): its text in the
// chart's one lastValueMark colour, on a chip of the figure's colour at the last bar. Checked here for every indicator
// of the catalog, with its default colours and with each colour the trader can pick, in every state its last bar can
// take, in both themes: that chip, made opaque over the axis' night where it is not, and the text's contrast on it.
const registered = vi.hoisted(() => {
  (globalThis as { window?: unknown }).window ??= { navigator: { userAgent: 'node' } };
  return new Map<string, IndicatorTemplate>();
});
vi.mock('klinecharts', async (importOriginal) => {
  const real = await importOriginal<typeof KLineCharts>();
  return { ...real, registerIndicator: (template: IndicatorTemplate) => registered.set(template.name, template) };
});
const { chartOptions } = await import('./theme.ts');
const { registerCustomIndicators } = await import('./custom-indicators.ts');
const { registerVolumeBars } = await import('./volume-bars.ts');
const { createOf } = await import('./use-indicators.ts');
const { INDICATOR_NAMES, SERIES_COLORS, defaultSetting } = await import('./indicator-catalog.ts');
type IndicatorName = (typeof INDICATOR_NAMES)[number];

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
const lastBars = (key: string) => HISTOGRAM.flatMap(([before, now]) => VOLUME.map((bar) => ({ prev: { [key]: before }, current: { ...bar, [key]: now } })));
// klinecharts keeps its own templates private. Theirs are a line per colour, and the bars of VOL, coloured by the
// candle's direction, and of AO, rising or falling, in the bars' up, down or neutral colour (index.esm.js).
const BUILT_IN_BARS: Partial<Record<IndicatorName, ('upColor' | 'downColor' | 'noChangeColor')[]>> = { VOL: ['upColor', 'downColor', 'noChangeColor'], AO: ['upColor', 'downColor'] };

type Tag = { figure: string; color: string };
// The colours an indicator's tags can take, as klinecharts picks them (eachFigures): a figure's default style by its
// type, from the indicator's styles or the chart's, then its own styles at the last bar.
function tagsOf(name: IndicatorName, colors: 'defaults' | (typeof SERIES_COLORS)[number], t: Tokens): Tag[] {
  const setting = defaultSetting(name);
  const create = createOf({ ...setting, colors: colors === 'defaults' ? setting.colors : setting.colors.map(() => colors) }, { collapse: true, up: false, down: false }, t, 'AIR', '1D');
  const defaults = chartOptions(t).styles.indicator as IndicatorStyle;
  const styles = (create.styles ?? {}) as Partial<IndicatorStyle>;
  const lines = styles.lines ?? defaults.lines;
  const bars = styles.bars ?? defaults.bars;
  const circles = styles.circles ?? defaults.circles;
  const template = registered.get(name);
  if (!template) {
    const lineTags = setting.colors.map((_, i) => ({ figure: `line ${i}`, color: lines[i % lines.length]!.color }));
    return [...lineTags, ...(BUILT_IN_BARS[name] ?? []).map((key) => ({ figure: `bar ${key}`, color: bars[0]![key] }))];
  }
  const indicator = { name, calcParams: create.calcParams, styles: create.styles, extendData: create.extendData };
  const count = { line: 0, bar: 0, circle: 0 };
  return (template.figures ?? []).flatMap((figure: IndicatorFigure) => {
    const type = figure.type as keyof typeof count;
    if (!(type in count)) return [];
    const i = count[type]++;
    const list = type === 'line' ? lines : type === 'bar' ? bars : circles;
    const base = list[i % list.length]!;
    const start = { ...base, color: 'color' in base ? base.color : base.noChangeColor };
    const states = figure.styles ? lastBars(figure.key).map((data) => ({ ...start, ...figure.styles!({ data, indicator, defaultStyles: defaults, barSpace: {} } as never) })) : [start];
    return states.map((style) => ({ figure: figure.key, color: String(style.color) }));
  });
}

describe("the indicators' value tags on the axis", () => {
  for (const [theme, t] of Object.entries(THEMES)) {
    it(`reads at 4.5:1 at least on every indicator, every colour and every last bar, in the ${theme} theme`, () => {
      registered.clear();
      registerCustomIndicators(t);
      registerVolumeBars(t);
      const ink = parse(chartOptions(t).styles.indicator!.lastValueMark!.text!.color!).slice(0, 3);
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

  it("writes in night, so the tag of a line unticked or of a pane folded, drawn transparent, vanishes into the axis", () => {
    for (const t of Object.values(THEMES)) expect(chartOptions(t).styles.indicator!.lastValueMark!.text!.color).toBe(t.night);
  });

  it("tags an Elliott Wave Oscillator or MACD bar on its sign's full ink, shrinking (0.90 after 1.20) as growing", () => {
    for (const t of Object.values(THEMES)) {
      registered.clear();
      registerCustomIndicators(t);
      const inks = (name: IndicatorName, key: string) => new Set(tagsOf(name, 'defaults', t).filter((tag) => tag.figure === key).map((tag) => tag.color));
      expect(inks('EWO', 'ewo')).toEqual(new Set([t['good-ink'], t['critical-ink'], t.muted]));
      expect(inks('MACD', 'macd')).toEqual(new Set([t['good-ink'], t['critical-ink'], t.muted]));
    }
  });
});
