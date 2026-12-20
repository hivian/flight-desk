import type * as KLineCharts from 'klinecharts';
import type { IndicatorTemplate, KLineData } from 'klinecharts';
import { describe, expect, it, vi } from 'vitest';
import type { Tokens } from '../tokens.ts';

// What the desk registers with KLineChart besides its overlays and its own indicators: the volume bars, the French
// words of the chart, its options and styles, the thin rectangles. KLineChart replaced by a recorder; a window for its
// user agent and a width by the letter for its text measure.
const recorded = vi.hoisted(() => {
  (globalThis as { window?: unknown }).window ??= { navigator: { userAgent: 'node' } };
  return { indicators: new Map<string, IndicatorTemplate>(), locales: [] as [string, Record<string, string>][], figures: [] as { name: string; draw: Function; checkEventOn: Function }[] };
});
vi.mock('klinecharts', async (importOriginal) => {
  const real = await importOriginal<typeof KLineCharts>();
  class Rect {
    attrs: unknown;
    styles: unknown;
    setAttrs(attrs: unknown) {
      this.attrs = attrs;
      return this;
    }
    setStyles(styles: unknown) {
      this.styles = styles;
      return this;
    }
    draw(ctx: { drawn: unknown[] }) {
      ctx.drawn.push(this.attrs);
    }
    checkEventOn() {
      return true;
    }
  }
  return {
    ...real,
    registerIndicator: (template: IndicatorTemplate) => recorded.indicators.set(template.name, template),
    registerLocale: (locale: string, words: Record<string, string>) => recorded.locales.push([locale, words]),
    registerFigure: (figure: { name: string; draw: Function; checkEventOn: Function }) => recorded.figures.push(figure),
    getFigureClass: () => Rect,
    utils: { ...real.utils, calcTextWidth: (text: string) => text.length * 6 },
  };
});
const { registerVolumeBars, volumeBarsLegend, VOLUME_BARS_CANDLES } = await import('./volume-bars.ts');
const { chartOptions, priceAxisWidth, registerFrenchLocale, TAG_TICK, tagHeight, tagWidth } = await import('./theme.ts');
const { registerThinRects } = await import('./thin-rects.ts');
const { registerCustomIndicators, HLC_BAND } = await import('./custom-indicators.ts');

const tokens = new Proxy({ font: 'B612', fontSize: 11 } as Record<string, unknown>, { get: (t, name) => t[name as string] ?? '#112233' }) as unknown as Tokens;
const palette = ['#00aa00', '#aa0000', '#aaaa00', '#888888'] as never;

describe('volume bars', () => {
  registerVolumeBars(tokens);
  const candles = (count: number): KLineData[] =>
    Array.from({ length: count }, (_, i) => ({ timestamp: i, open: 100, close: i === count - 1 ? 104 : 101, high: 105, low: 99, volume: i === count - 1 ? 100_000 : 10_000 }));

  it('legends a bar with its class and its ratio to the average, a muted mark before any', () => {
    expect(volumeBarsLegend(undefined, '1 M', tokens, palette)).toHaveLength(1);
    const [mark, ratio] = volumeBarsLegend({ volume: 1, kind: 'high', up: true, relative: 2.4 }, '1 M', tokens, palette);
    expect((mark!.value as { text: string }).text).toBe('1 M');
    expect((ratio!.value as { text: string }).text).toMatch(/×2,4/);
  });

  it('colours each bar by its class, a low one hollow, and none when its pane is folded', async () => {
    const volume = recorded.indicators.get('VOLB')!;
    const indicator = { calcParams: volume.calcParams, extendData: { colors: palette, collapsed: false } };
    const result = (await volume.calc!(candles(30), indicator as never)) as { kind: string }[];
    expect(result).toHaveLength(30);
    expect(result.at(-1)!.kind).toBe('high');
    const styles = volume.figures![0]!.styles as (a: unknown) => Record<string, unknown>;
    expect(styles({ data: { current: result.at(-1) }, indicator })).toHaveProperty('color');
    // Hollow, its colour kept for the value's tag on the axis.
    const low = styles({ data: { current: { ...result.at(-1), kind: 'low', up: true } }, indicator });
    expect(low).toMatchObject({ style: 'stroke' });
    expect(low.color).toBe(low.borderColor);
    expect(low.color).not.toBe('transparent');
    expect(styles({ data: { current: undefined }, indicator })).toHaveProperty('color');
    expect(styles({ data: { current: result.at(-1) }, indicator: { ...indicator, extendData: { colors: palette, collapsed: true } } })).toEqual({ color: 'transparent' });
  });

  it('paints the candles of high-volume bars in their colour, hollow when rising on a hollow chart, not on bars nor area', async () => {
    const template = recorded.indicators.get(VOLUME_BARS_CANDLES)!;
    const data = candles(30);
    const indicator = { calcParams: template.calcParams, extendData: { colors: palette }, result: await template.calc!(data, { calcParams: template.calcParams } as never) };
    const run = (type: string) => {
      const calls: string[] = [];
      const ctx = new Proxy({} as Record<string, unknown>, { get: (_t, name) => () => void calls.push(String(name)), set: () => true });
      template.draw!({
        ctx: ctx as never,
        chart: { getStyles: () => ({ candle: { type } }), getDataList: () => data, getVisibleRange: () => ({ from: 0, to: data.length }), getBarSpace: () => ({ gapBar: 6 }) } as never,
        indicator: indicator as never,
        bounding: {} as never,
        xAxis: { convertToPixel: (i: number) => i * 10 } as never,
        yAxis: { convertToPixel: (v: number) => 400 - v } as never,
      });
      return calls;
    };
    expect(run('candle_solid')).toContain('fillRect');
    expect(run('candle_up_stroke')).toContain('strokeRect');
    expect(run('ohlc')).toEqual([]);
    expect(template.createTooltipDataSource!({} as never)).toMatchObject({ legends: [] });
  });

  it('fills the HLC band from the highs back along the lows, and puts both in the price scale', async () => {
    registerCustomIndicators(tokens);
    const band = recorded.indicators.get(HLC_BAND)!;
    const data = candles(3).map((bar, i) => ({ ...bar, high: bar.high + i, low: bar.low - i }));
    expect(await band.calc!(data, {} as never)).toEqual(data.map(({ high, low }) => ({ high, low })));
    const points: number[] = [];
    const ctx = new Proxy({} as Record<string, unknown>, { get: (_t, name) => (_x: number, y: number) => void (name === 'lineTo' && points.push(y)), set: () => true });
    band.draw!({
      ctx: ctx as never,
      chart: { getDataList: () => data, getVisibleRange: () => ({ from: 0, to: data.length }) } as never,
      indicator: {} as never,
      bounding: {} as never,
      xAxis: { convertToPixel: (i: number) => i * 10 } as never,
      yAxis: { convertToPixel: (v: number) => v } as never,
    });
    expect(points).toEqual([...data.map((bar) => bar.high), ...data.map((bar) => bar.low).reverse()]);
  });
});

describe('chart theme', () => {
  it('speaks French on the chart, and writes its dates by the axis or the crosshair', () => {
    registerFrenchLocale();
    expect(recorded.locales[0]![1]).toMatchObject({ open: 'O ', low: 'B ', day: 'j' });
    const options = chartOptions(tokens);
    expect(options.locale).toBe('fr-FR');
    expect(options.styles.grid).toEqual({ show: false });
    const at = Date.UTC(2026, 10, 13, 14, 30);
    expect(options.formatter.formatDate({ timestamp: at, template: 'YYYY-MM-DD HH:mm', type: 'crosshair' })).toMatch(/13/);
    expect(options.formatter.formatDate({ timestamp: at, template: 'YYYY-MM-DD', type: 'tooltip' })).toMatch(/2026/);
    expect(options.formatter.formatDate({ timestamp: at, template: 'YYYY', type: 'xAxis' })).toBe('2026');
    expect(options.thousandsSeparator.format('1234.5')).toMatch(/1\s234,5/);
  });

  it('sizes the price axis for twice the highest price loaded and its tick, none before any bar', () => {
    expect(tagHeight(tokens)).toBeGreaterThan(11);
    // The text's width and a padding on each side.
    expect(tagWidth('152,00', tokens)).toBeGreaterThan(36);
    expect(priceAxisWidth({ getDataList: () => [{ high: 150 }, { high: 160 }] } as never, (p) => p.toFixed(2), tokens)).toBe(Math.ceil(tagWidth('320.00', tokens)) + TAG_TICK + 8);
    expect(priceAxisWidth({ getDataList: () => [] } as never, String, tokens)).toBeNull();
  });
});

describe('thin rectangles', () => {
  it('fills a rectangle thinner than its border, once registered, and leaves the others to the original', () => {
    registerThinRects();
    registerThinRects();
    expect(recorded.figures).toHaveLength(1);
    const [rect] = recorded.figures;
    const drawn: unknown[] = [];
    const filled: unknown[] = [];
    const ctx = { drawn, fillRect: (...args: unknown[]) => filled.push(args), fillStyle: '' };
    rect!.draw(ctx, { x: 0, y: 0, width: 1, height: 20 }, { style: 'stroke_fill', borderSize: 1, borderColor: '#fff' });
    rect!.draw(ctx, { x: 0, y: 0, width: 40, height: 20 }, { style: 'stroke_fill', borderSize: 1, borderColor: '#fff' });
    rect!.draw(ctx, { x: 0, y: 0, width: 1, height: 20 }, { style: 'fill' });
    expect(drawn).toHaveLength(3);
    expect(filled).toEqual([[0, 0, 1, 20]]);
    expect(rect!.checkEventOn({ x: 0, y: 0 }, { x: 0, y: 0, width: 1, height: 1 }, {})).toBe(true);
  });
});
