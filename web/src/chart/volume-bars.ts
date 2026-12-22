import { registerIndicator, type KLineData, type TooltipLegend } from 'klinecharts';
import { formatFixed } from '../format.ts';
import type { Tokens } from '../tokens.ts';
import { CATALOG, type IndicatorName } from './indicator-catalog.ts';
import { readExtend } from './indicator-extend.ts';
import { msg, translated } from '../../../shared/i18n.ts';
import { classifyVolume, volumeSlot, type VolumeBar, type VolumeBarsSettings, type VolumeKind } from '../../../shared/volume-classes.ts';

// Its name in the catalog; the companion paints the candles.
const VOLUME_BARS = 'VOLB' satisfies IndicatorName;
export const VOLUME_BARS_CANDLES = 'VOLB_CANDLES';

type Palette = readonly string[];
const KIND_LABEL = translated<Record<VolumeKind, string>>({ high: msg('fort'), low: msg('faible'), churn: 'churn', normal: 'normal' });
const BAR_MARK = '■ ';

const volumeBarColor = (bar: VolumeBar, palette: Palette, t: Tokens): string => palette[volumeSlot(bar)] ?? t.muted;

// The legend names the kind in words and gives the relative volume: the colour is never the only cue.
export function volumeBarsLegend(bar: VolumeBar | undefined, value: string, t: Tokens, palette: Palette): TooltipLegend[] {
  if (!bar) return [{ title: { text: BAR_MARK, color: t.muted }, value: { text: value, color: t.ink } }];
  return [
    { title: { text: BAR_MARK, color: volumeBarColor(bar, palette, t) }, value: { text: value, color: t.ink } },
    { title: { text: '', color: t.muted }, value: { text: `×${formatFixed(bar.relative, 1)} ${KIND_LABEL[bar.kind]}`, color: t['ink-2'] } },
  ];
}

// The catalog's params of the volume bars, in their order.
const PARAM_ORDER = ['maLength', 'lookback', 'minVolume', 'highRelative', 'lowRelative'] as const satisfies readonly (keyof VolumeBarsSettings)[];
const CALC_PARAMS = [...CATALOG.VOLB.defaults];
const settingsFrom = (params: readonly number[]) =>
  Object.fromEntries(PARAM_ORDER.map((key, i) => [key, params[i] ?? CALC_PARAMS[i]!])) as VolumeBarsSettings;

export function registerVolumeBars(t: Tokens): void {
  const calc = (dataList: KLineData[], indicator: { calcParams: number[] }) => classifyVolume(dataList, settingsFrom(indicator.calcParams));

  registerIndicator<VolumeBar, number>({
    name: VOLUME_BARS,
    shortName: 'Barres de volume',
    series: 'volume',
    calcParams: CALC_PARAMS,
    precision: 0,
    shouldFormatBigNumber: true,
    minValue: 0,
    figures: [
      {
        key: 'volume',
        title: 'Volume : ',
        type: 'bar',
        baseValue: 0,
        styles: ({ data, indicator }) => {
          // Folded down to its legend: the bars go unseen, their values stay in the legend.
          const { collapsed, colors } = readExtend(indicator);
          if (collapsed) return { color: 'transparent' };
          const bar = data.current;
          const color = bar ? volumeBarColor(bar, colors, t) : t['candle-down'];
          // Low volume is drawn hollow, so it never rests on its grey alone; its colour still fills the value's tag on the axis.
          return bar?.kind === 'low' ? { style: 'stroke', color, borderColor: color, borderSize: 1 } : { color };
        },
      },
    ],
    calc,
  });

  // "Color candles": the exceptional bars painted over the price candles.
  registerIndicator<VolumeBar, number>({
    name: VOLUME_BARS_CANDLES,
    shortName: '',
    calcParams: CALC_PARAMS,
    figures: [],
    calc,
    createTooltipDataSource: () => ({ name: '', calcParamsText: '', features: [], legends: [] }),
    draw: ({ ctx, chart, indicator, xAxis, yAxis }) => {
      // The painted candles follow the chart's style: hollow where its candles are hollow, none on bars or a line.
      const style = chart.getStyles().candle.type;
      if (style === 'ohlc' || style === 'area') return true;
      // The desk offers solid candles, or hollow rising ones (CANDLE_STYLES).
      const hollowUp = style === 'candle_up_stroke';
      const data = chart.getDataList();
      const { from, to } = chart.getVisibleRange();
      const half = Math.max(1, chart.getBarSpace().gapBar / 2);
      for (let i = from; i < to; i++) {
        const bar = indicator.result[i];
        const candle = data[i];
        // Only the bars that tell something: high volume and churn. Low and ordinary volume leave the candle as it is.
        if (!bar || !candle || bar.kind === 'normal' || bar.kind === 'low') continue;
        const x = Math.round(xAxis.convertToPixel(i)) + 0.5;
        const top = yAxis.convertToPixel(Math.max(candle.open, candle.close));
        const bottom = yAxis.convertToPixel(Math.min(candle.open, candle.close));
        const color = volumeBarColor(bar, readExtend(indicator).colors, t);
        ctx.strokeStyle = color;
        ctx.fillStyle = color;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x, yAxis.convertToPixel(candle.high));
        ctx.lineTo(x, top);
        ctx.moveTo(x, bottom);
        ctx.lineTo(x, yAxis.convertToPixel(candle.low));
        ctx.stroke();
        const height = Math.max(1, bottom - top);
        if (bar.up && hollowUp) ctx.strokeRect(x - half, top, half * 2, height);
        else ctx.fillRect(x - half, top, half * 2, height);
      }
      return true;
    },
  });
}
