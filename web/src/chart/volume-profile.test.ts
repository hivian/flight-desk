import type { Chart, KLineData } from 'klinecharts';
import { describe, expect, it } from 'vitest';
import { hitsVolumeProfile, rowHeight } from './volume-profile.ts';

// Rows of 1 from 10 to 14 over these candles: 100 bought and 100 sold at 11, the POC; 100 bought at 10; 50 at 13.
const candles: KLineData[] = [
  { timestamp: 0, open: 10, high: 12, low: 10, close: 12, volume: 200 },
  { timestamp: 1, open: 12, high: 12, low: 11, close: 11, volume: 100 },
  { timestamp: 2, open: 13, high: 14, low: 13, close: 14, volume: 50 },
];
const chart = { getVisibleRange: () => ({ from: 0, to: candles.length, realFrom: 0, realTo: candles.length }), getDataList: () => candles } as unknown as Chart;
// 24 rows asked would split 10 to 14 finer: 4 rows keep the figures round. Bars take up to 30 % of a 1 000 px pane.
const indicator = (hidden = '') => ({ calcParams: [4, 70, 30], extendData: { hidden } });
const PANE = 1000;

describe('hitsVolumeProfile', () => {
  it('finds a bar from its right end to its length, the longest at the POC filling the 300 px', () => {
    expect(hitsVolumeProfile(chart, indicator(), 701, 11.5, PANE)).toBe(true);
    expect(hitsVolumeProfile(chart, indicator(), 699, 10.5, PANE)).toBe(false);
    // 100 of the 200 at the POC: 150 px.
    expect(hitsVolumeProfile(chart, indicator(), 851, 10.5, PANE)).toBe(true);
  });

  it('counts the POC row across the pane, unless the POC is unticked, and the ticked sides only', () => {
    expect(hitsVolumeProfile(chart, indicator(), 100, 11.5, PANE)).toBe(true);
    expect(hitsVolumeProfile(chart, indicator('2'), 100, 11.5, PANE)).toBe(false);
    // Without the buyers, the row at 10 has no bar.
    expect(hitsVolumeProfile(chart, indicator('0'), 990, 10.5, PANE)).toBe(false);
  });

  it('misses outside the prices traded', () => {
    expect(hitsVolumeProfile(chart, indicator(), 990, 20, PANE)).toBe(false);
  });
});

describe('rowHeight', () => {
  it('parts tall rows by a pixel, and lets thin ones touch without overlapping', () => {
    expect(rowHeight(12)).toBe(11);
    expect(rowHeight(1.4)).toBe(1.4);
    expect(rowHeight(0.7)).toBe(0.7);
  });
});
