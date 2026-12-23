import type { Chart } from 'klinecharts';
import { describe, expect, it, vi } from 'vitest';

// KLineChart reads the browser's user agent as it loads: a window enough for it, before the imports.
vi.hoisted(() => {
  (globalThis as { window?: unknown }).window ??= { navigator: { userAgent: 'node' } };
});
import { HLC_BAND } from './custom-indicators.ts';
import { resetView, setPriceScale, showOrder, visiblePrices } from './price-axis.ts';
import { CANDLE_PANE } from './theme.ts';

// A chart of 400 px of height where a price is 1 per pixel from 200 at the top.
const chartOf = (height: number | null) =>
  ({
    getSize: vi.fn(() => (height === null ? null : { height, width: 300 })),
    convertFromPixel: vi.fn((points: { y: number }[]) => points.map(({ y }) => ({ value: 200 - y }))),
    overrideYAxis: vi.fn(),
    setBarSpace: vi.fn(),
    scrollToRealTime: vi.fn(),
    setOffsetRightDistance: vi.fn(),
    getDataList: vi.fn(() => (height === null ? [] : [{ close: 150 }, { close: 190 }])),
  }) as unknown as Chart & Record<string, ReturnType<typeof vi.fn>>;

describe('price axis', () => {
  it('reads the prices shown, edge to edge, none before the pane has a size', () => {
    // The top at 200, the bottom 400 px lower.
    expect(visiblePrices(chartOf(400))).toEqual([-200, 200]);
    expect(visiblePrices(chartOf(null))).toBeNull();
  });

  it('puts the view back: the default bar space, the last bar, the scale kept', () => {
    const chart = chartOf(400);
    resetView(chart, 'logarithm');
    expect(chart.setBarSpace).toHaveBeenCalledWith(10);
    expect(chart.scrollToRealTime).toHaveBeenCalled();
    expect(chart.overrideYAxis).toHaveBeenCalledWith(expect.objectContaining({ paneId: CANDLE_PANE, name: 'logarithm' }));
    setPriceScale(chart, 'normal');
    expect(chart.overrideYAxis).toHaveBeenLastCalledWith(expect.objectContaining({ paneId: CANDLE_PANE, name: 'normal' }));
  });

  it('puts the last price in the middle for an order, room after it, with the candles, the stop and the target in view', () => {
    // The prices at the pane's two edges, klinecharts' gaps added, for candles from 100 to 200.
    const edges = (scale: 'normal' | 'logarithm', levels: number[]) => {
      const chart = chartOf(400);
      showOrder(chart, scale, levels);
      expect(chart.setOffsetRightDistance).toHaveBeenCalledWith(120);
      const { createRange } = vi.mocked(chart.overrideYAxis).mock.calls[0]![0] as unknown as { createRange: (params: unknown) => { realFrom: number; realTo: number; realRange: number } };
      const { realFrom, realTo, realRange } = createRange({ defaultRange: { from: 100, to: 200 } });
      expect(realRange).toBeCloseTo(realTo - realFrom);
      return [realFrom - 0.1 * realRange, realTo + 0.2 * realRange] as const;
    };
    for (const [levels, low, high] of [[[], 100, 200], [[190, 180, 320], 100, 320], [[190, 210, 40], 40, 210]] as const) {
      const [bottom, top] = edges('normal', [...levels]);
      expect((bottom + top) / 2).toBeCloseTo(190);
      expect(bottom).toBeLessThan(low);
      expect(top).toBeGreaterThan(high);
    }
    const [bottom, top] = edges('logarithm', [180, 320]);
    expect((bottom + top) / 2).toBeCloseTo(Math.log10(191));
    // No candle yet: nothing to stand on.
    const empty = chartOf(null);
    showOrder(empty, 'normal', []);
    expect(empty.overrideYAxis).not.toHaveBeenCalled();
  });

  it('keeps the highest candle and its price mark under the legend, however short the pane', () => {
    // The legend 52 px down, a row of 12 + 4 + 4 px per indicator on the prices; the mark 7 px over the high, ± 6.
    const chartWith = (height: number, indicators: string[]) =>
      ({
        getSize: () => ({ height }),
        getIndicators: () => indicators.map((name) => ({ name })),
        getStyles: () => ({ candle: { tooltip: { offsetTop: 52 }, priceMark: { high: { textSize: 12 } } }, indicator: { tooltip: { title: { size: 12, marginTop: 4, marginBottom: 4 } } } }),
      }) as unknown as Chart;
    // The band above the prices once klinecharts adds its gaps (20 % of the range above, 10 % below), in pixels.
    const bandAbove = (scale: 'normal' | 'logarithm', height: number, indicators: string[]) => {
      const chart = chartOf(height);
      setPriceScale(chart, scale);
      const { createRange } = vi.mocked(chart.overrideYAxis).mock.calls[0]![0] as unknown as { createRange: (params: unknown) => { realFrom: number; realTo: number; realRange: number } };
      const from = 100;
      const to = 200;
      const range = createRange({ chart: chartWith(height, indicators), paneId: CANDLE_PANE, defaultRange: { from, to, range: 100, realFrom: from, realTo: to, realRange: 100, displayFrom: from, displayTo: to, displayRange: 100 } });
      const high = scale === 'normal' ? to : Math.log10(1 + to);
      return ((range.realTo + 0.2 * range.realRange - high) / (1.3 * range.realRange)) * height;
    };
    // Tall, klinecharts' own band (20 / 130 of the pane) is room enough.
    expect(bandAbove('normal', 900, ['MA'])).toBeCloseTo((900 * 0.2) / 1.3);
    // Shortened by indicator panes: 52 + 20 for the SMA's row (none for the HLC band) + 7 + 6 + 2 for the mark.
    expect(bandAbove('normal', 400, ['MA', HLC_BAND])).toBeCloseTo(87);
    expect(bandAbove('logarithm', 400, ['MA', 'BOLL'])).toBeCloseTo(107);
    // A pane too short for it: half of it at most, the candles keep the rest.
    expect(bandAbove('normal', 120, ['MA'])).toBeCloseTo(60);
  });
});
