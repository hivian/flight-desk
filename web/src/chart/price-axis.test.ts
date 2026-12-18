import type { Chart } from 'klinecharts';
import { describe, expect, it, vi } from 'vitest';

// KLineChart reads the browser's user agent as it loads: a window enough for it, before the imports.
vi.hoisted(() => {
  (globalThis as { window?: unknown }).window ??= { navigator: { userAgent: 'node' } };
});
import { resetView, setPriceScale, visiblePrices } from './price-axis.ts';
import { CANDLE_PANE } from './theme.ts';

// A chart of 400 px of height where a price is 1 per pixel from 200 at the top.
const chartOf = (height: number | null) =>
  ({
    getSize: vi.fn(() => (height === null ? null : { height })),
    convertFromPixel: vi.fn((points: { y: number }[]) => points.map(({ y }) => ({ value: 200 - y }))),
    overrideYAxis: vi.fn(),
    setBarSpace: vi.fn(),
    scrollToRealTime: vi.fn(),
  }) as unknown as Chart & Record<string, ReturnType<typeof vi.fn>>;

describe('price axis', () => {
  it('reads the prices shown, between its margins, none before the pane has a size', () => {
    // 20 % from the top: 200 − 80; 10 % from the bottom: 200 − 360.
    expect(visiblePrices(chartOf(400))).toEqual([-160, 120]);
    expect(visiblePrices(chartOf(null))).toBeNull();
  });

  it('puts the view back: the default bar space, the last bar, the scale kept', () => {
    const chart = chartOf(400);
    resetView(chart, 'logarithm');
    expect(chart.setBarSpace).toHaveBeenCalledWith(10);
    expect(chart.scrollToRealTime).toHaveBeenCalled();
    expect(chart.overrideYAxis).toHaveBeenCalledWith({ paneId: CANDLE_PANE, name: 'logarithm' });
    setPriceScale(chart, 'normal');
    expect(chart.overrideYAxis).toHaveBeenLastCalledWith({ paneId: CANDLE_PANE, name: 'normal' });
  });
});
