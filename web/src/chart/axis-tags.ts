import {
  registerOverlay,
  utils,
  type AxisTick,
  type BarSpace,
  type Bounding,
  type Chart,
  type Indicator,
  type IndicatorStyle,
  type Overlay,
  type OverlayFigure,
  type YAxis,
} from 'klinecharts';
import type { Tokens } from '../tokens.ts';
import { accountLineAxisTags } from './account-line-overlay.ts';
import { ACCOUNT_LINE_OVERLAY } from './account-lines.ts';
import { readExtend } from './indicator-extend.ts';
import { planAxisTags, POSITION_OVERLAY } from './position-overlay.ts';
import { SESSION_LINE_OVERLAY } from './session-line.ts';
import { sessionLineAxisTags } from './session-line-overlay.ts';
import { CANDLE_PANE, lastPriceColors, TAG_TICK, tagFigure, tagHeight, type TagColors } from './theme.ts';

// Every value tagged on a pane's axis, drawn by one overlay per pane: the indicators' values of the day, and on the
// price pane the last price, the plan's levels, the position, the orders, the alerts and the price outside the session.
// klinecharts draws each tag on its own (IndicatorLastValueView), over the others and over the graduations. Here they
// are laid out together: each as close to its value as the others leave it, a tick from the axis to its true level.
export const AXIS_TAGS_OVERLAY = 'axisTags';
export type AxisTagsData = { tokens: Tokens };

// A value to tag: the true value, the text printed, its chip's colours. A value beyond the pane waits at the edge it went
// past, a triangle pointing there, unless `edge` is false: an account line already says so on the pane.
export type AxisTag = { value: number; text: string; colors: TagColors; edge?: false };

const TAG_GAP = 1;
const CLEAR = 'transparent';
// klinecharts' price precision when the stock gives none.
const PRICE_PRECISION = 2;

// The tags' centres, from their true heights (`ys`, any order) to heights `pitch` apart at least, in the same order, by
// the smallest total move, all within [top, bottom]. Isotonic regression in L1: in order of height, each tag's centre
// less its rank's pitch must not decrease; pooling the adjacent tags that break it and taking each pool's median
// (Pool Adjacent Violators) is the least total move, then each pool clamps to the pane. A pool of even size takes the
// middle of its two medians: two tags push each other apart by half the overlap each, and a tag drifting moves its
// neighbours smoothly, with no jump from a frame to the next. Too many tags for the pane share it evenly. Two tags at one
// height keep the order given. The centres come out on whole pixels.
export function stackTags(ys: readonly number[], pitch: number, top: number, bottom: number): number[] {
  const order = ys.map((_, i) => i).sort((a, b) => ys[a]! - ys[b]!);
  const centres = new Array<number>(ys.length);
  if (order.length === 0) return centres;
  const last = order.length - 1;
  if (last * pitch > bottom - top) {
    order.forEach((i, rank) => (centres[i] = Math.round(top + (rank * (bottom - top)) / Math.max(last, 1))));
    return centres;
  }
  const pools: { values: number[]; level: number }[] = [];
  order.forEach((i, rank) => {
    let pool = { values: [ys[i]! - rank * pitch], level: ys[i]! - rank * pitch };
    while (pools.length > 0 && pools.at(-1)!.level > pool.level) {
      const values = [...pools.pop()!.values, ...pool.values].sort((a, b) => a - b);
      const half = values.length / 2;
      pool = { values, level: values.length % 2 ? values[Math.floor(half)]! : (values[half - 1]! + values[half]!) / 2 };
    }
    pools.push(pool);
  });
  let rank = 0;
  for (const pool of pools) {
    const level = Math.round(Math.min(Math.max(pool.level, top), bottom - last * pitch));
    for (let n = 0; n < pool.values.length; n++, rank++) centres[order[rank]!] = level + rank * pitch;
  }
  return centres;
}

// The graduations a tag lies over, wholly or in part: hidden, so no number prints through or behind a tag.
export const coveredTicks = (ticks: readonly AxisTick[], centres: readonly number[], tagHalf: number, textHalf: number) =>
  ticks.filter((tick) => centres.some((centre) => Math.abs(tick.coord - centre) < tagHalf + textHalf + TAG_GAP));

// Each figure's colour at a bar, as klinecharts paints it (eachFigures): its type's default style, the indicator's or
// the chart's, then the figure's own styles at that bar.
export function figureColors(indicator: Pick<Indicator, 'figures' | 'styles' | 'result'>, defaults: IndicatorStyle, at: number, barSpace: BarSpace) {
  const lists = { line: indicator.styles?.lines ?? defaults.lines, bar: indicator.styles?.bars ?? defaults.bars, circle: indicator.styles?.circles ?? defaults.circles };
  const count = { line: 0, bar: 0, circle: 0 };
  const data = { prev: indicator.result[at - 1], current: indicator.result[at], next: indicator.result[at + 1] };
  return indicator.figures.flatMap((figure) => {
    const type = figure.type as keyof typeof count;
    if (!(type in count)) return [];
    const list = lists[type] as Record<string, unknown>[];
    const base = list[count[type]++ % list.length]!;
    const start = type === 'line' ? base : { ...base, color: base.noChangeColor };
    const own = figure.styles?.({ data, indicator, defaultStyles: defaults, barSpace } as never) as { color?: string; borderColor?: string } | undefined;
    // A dimmed bar's tag in its full colour, kept in its border (barStyle).
    return [{ key: figure.key, color: String(own?.borderColor ?? own?.color ?? start.color) }];
  });
}

// A value written as klinecharts writes the axis' own: through the axis (a percentage, a logarithm), to the precision
// given, big numbers shortened to a decimal (145.441M ran past the axis), with the desk's thousands.
function valueText(chart: Chart, yAxis: YAxis, value: number, precision: number, big: boolean): string {
  const range = yAxis.getRange();
  const text = yAxis.displayValueToText(yAxis.realValueToDisplayValue(yAxis.valueToRealValue(value, { range }), { range }), precision);
  return chart.getDecimalFold().format(chart.getThousandsSeparator().format(big ? utils.formatBigNumber(text).replace(/\d+\.\d+/, (n) => String(Math.round(Number(n) * 10) / 10)) : text));
}

const OVERLAY_TAGS: Record<string, (overlay: Overlay) => AxisTag[]> = {
  [POSITION_OVERLAY]: planAxisTags,
  [ACCOUNT_LINE_OVERLAY]: accountLineAxisTags,
  [SESSION_LINE_OVERLAY]: sessionLineAxisTags,
};

function paneTags(chart: Chart, paneId: string, yAxis: YAxis, t: Tokens): AxisTag[] {
  const data = chart.getDataList();
  const at = data.length - 1;
  const defaults = chart.getStyles().indicator;
  const tags = chart.getIndicators({ paneId }).flatMap((indicator) => {
    // Hidden, or its pane folded to its legend: no tag. Nor for a line unticked, drawn transparent.
    if (!indicator.visible || readExtend(indicator)?.collapsed) return [];
    const values = (indicator.result[at] ?? {}) as Record<string, unknown>;
    return figureColors(indicator, defaults, at, chart.getBarSpace()).flatMap(({ key, color }) => {
      const value = values[key];
      if (typeof value !== 'number' || !Number.isFinite(value) || color === CLEAR) return [];
      return [{ value, text: valueText(chart, yAxis, value, indicator.precision, indicator.shouldFormatBigNumber), colors: { fill: color, ink: t.night } }];
    });
  });
  const close = data[at]?.close;
  if (paneId === CANDLE_PANE && close !== undefined) {
    tags.push({ value: close, text: valueText(chart, yAxis, close, chart.getSymbol()?.pricePrecision ?? PRICE_PRECISION, false), colors: lastPriceColors(t) });
  }
  for (const overlay of chart.getOverlays({ paneId })) if (overlay.visible) tags.push(...(OVERLAY_TAGS[overlay.name]?.(overlay) ?? []));
  return tags;
}

// The axis' figures: the graduations under a tag hidden, then each tag with its tick to its true level (a triangle when
// that level lies beyond the pane), then the tags themselves at their stacked heights.
function axisFigures(tags: readonly AxisTag[], yAxis: YAxis, bounding: Bounding, tickTextSize: number, t: Tokens): OverlayFigure[] {
  const height = tagHeight(t);
  const half = height / 2;
  const [top, bottom] = [half, bounding.height - half];
  const placed = tags.flatMap((tag) => {
    const y = yAxis.convertToPixel(tag.value);
    const beyond = y < 0 ? -1 : y > bounding.height ? 1 : 0;
    return beyond !== 0 && tag.edge === false ? [] : [{ tag, y, beyond }];
  });
  // klinecharts rounds a value's height to the pixel: two values on one pixel keep their order by value.
  placed.sort((a, b) => a.y - b.y || (b.tag.value - a.tag.value) * (yAxis.reverse ? -1 : 1));
  // From their true heights, those beyond the pane too: they keep their values' order at its edge.
  const centres = stackTags(placed.map(({ y }) => y), height + TAG_GAP, top, bottom);
  const textHalf = tickTextSize / 2;
  const masks = coveredTicks(yAxis.getTicks(), centres, half, textHalf).map((tick): OverlayFigure => ({
    type: 'rect',
    ignoreEvent: true,
    attrs: { x: 1, y: tick.coord - textHalf - TAG_GAP, width: bounding.width - 1, height: 2 * (textHalf + TAG_GAP) },
    styles: { style: 'fill', color: t.night },
  }));
  const ticks = placed.map(({ tag, y, beyond }, i): OverlayFigure => {
    const centre = centres[i]!;
    const color = tag.colors.border ?? tag.colors.fill;
    if (beyond !== 0) {
      const [tip, base] = [centre + beyond * (TAG_TICK / 2), centre - beyond * (TAG_TICK / 2)];
      return { type: 'polygon', ignoreEvent: true, attrs: { coordinates: [{ x: 0, y: base }, { x: TAG_TICK, y: base }, { x: TAG_TICK / 2, y: tip }] }, styles: { style: 'fill', color } };
    }
    // Straight across while the tag still spans its level; pushed off it, from the level to the tag's nearest edge.
    const reach = Math.min(Math.max(y, centre - half + 1), centre + half - 1);
    return { type: 'line', ignoreEvent: true, attrs: { coordinates: [{ x: 0, y }, { x: TAG_TICK, y: reach }] }, styles: { style: 'solid', color, size: 1 } };
  });
  return [...masks, ...ticks, ...placed.map(({ tag }, i) => tagFigure(TAG_TICK, centres[i]!, tag.text, tag.colors, t))];
}

export function registerAxisTagsOverlay(): void {
  registerOverlay<AxisTagsData>({
    name: AXIS_TAGS_OVERLAY,
    totalStep: 2,
    lock: true,
    needDefaultPointFigure: false,
    needDefaultXAxisFigure: false,
    needDefaultYAxisFigure: false,
    createYAxisFigures: ({ chart, overlay, bounding, yAxis }) => {
      const t = overlay.extendData?.tokens;
      if (!t || !yAxis) return [];
      return axisFigures(paneTags(chart, overlay.paneId, yAxis, t), yAxis, bounding, chart.getStyles().yAxis.tickText.size, t);
    },
  });
}
