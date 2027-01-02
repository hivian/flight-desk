import {
  utils,
  type Chart,
  type DeepPartial,
  type OverlayFigure,
  type Period as KPeriod,
  type Styles,
} from 'klinecharts';
import { BROWSER_TIME_ZONE, dateFormat, formatNumberText, LOCALE, type DateFormat } from '../format.ts';
import { withAlpha, type Tokens } from '../tokens.ts';
import { DEFAULT_WIDTH, SERIES_COLORS } from './indicator-catalog.ts';

export const CANDLE_PANE = 'candle_pane';
const TAG_PADDING = { x: 4, y: 2 };
const TAG_RADIUS = 2;
const TAG_WEIGHT = 700;

// A bar of a day or more is stamped at midnight UTC of its day: the chart reads it in UTC, the browser's clock would date
// it the day before west of London. A shorter bar is a moment, on the browser's clock.
export const barTimeZone = (type: KPeriod['type'] | undefined) => (type === 'second' || type === 'minute' || type === 'hour' ? BROWSER_TIME_ZONE : 'UTC');

const chartFormats = (zone: Intl.DateTimeFormatOptions) => ({
  axis: {
    'HH:mm': dateFormat({ ...zone, hour: '2-digit', minute: '2-digit' }),
    'HH:mm:ss': dateFormat({ ...zone, hour: '2-digit', minute: '2-digit', second: '2-digit' }),
    'MM-DD': dateFormat({ ...zone, day: 'numeric', month: 'short' }),
    'YYYY-MM': dateFormat({ ...zone, month: 'short', year: 'numeric' }),
    YYYY: dateFormat({ ...zone, year: 'numeric' }),
  } as Record<string, DateFormat>,
  date: dateFormat({ ...zone, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }),
  dateTime: dateFormat({ ...zone, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }),
});
const BROWSER_FORMATS = chartFormats({});
const UTC_FORMATS = chartFormats({ timeZone: 'UTC' });

// `dateTimeFormat` is klinecharts' own, in the zone the chart was set to (barTimeZone).
function formatChartDate({ dateTimeFormat, timestamp, template, type }: { dateTimeFormat: Intl.DateTimeFormat; timestamp: number; template: string; type: string }) {
  const formats = dateTimeFormat.resolvedOptions().timeZone === 'UTC' ? UTC_FORMATS : BROWSER_FORMATS;
  const axisFormat = type === 'xAxis' ? formats.axis[template] : undefined;
  return (axisFormat ?? (template.includes('HH') ? formats.dateTime : formats.date)).format(timestamp);
}

// The washes of the chart: the area under the line, a pane separator grabbed, a drawing's fill.
const ALPHA = { area: 0.16, separatorActive: 0.15, drawingFill: 0.06 };

export const chartOptions = (tokens: Tokens) => ({
  locale: LOCALE,
  timezone: BROWSER_TIME_ZONE,
  styles: chartStyles(tokens),
  formatter: { formatDate: formatChartDate },
  thousandsSeparator: { format: formatNumberText },
});

export type TagColors = { fill: string; ink: string; border?: string };
// The gap between a line's right end and its label.
export const LABEL_INSET = 8;
// A label on the chart rather than a tag on the axis: more room around its text.
export const LABEL_PADDING = { x: 6, y: 3 };

type TagLayout = { align?: CanvasTextAlign; baseline?: CanvasTextBaseline; padding?: { x: number; y: number }; weight?: number };

// A text on a chip of its colour: the axis tags, the plan's labels, the drawings' measures.
export function tagFigure(x: number, y: number, text: string, { fill, ink, border }: TagColors, t: Tokens, layout: TagLayout = {}): OverlayFigure {
  const { align = 'left', baseline = 'middle', padding = TAG_PADDING, weight = TAG_WEIGHT } = layout;
  return {
    type: 'text',
    ignoreEvent: true,
    attrs: { x, y, text, align, baseline },
    styles: {
      style: border ? 'stroke_fill' : 'fill',
      color: ink,
      size: t.fontSize,
      family: t.font,
      weight,
      backgroundColor: fill,
      borderColor: border ?? fill,
      borderSize: border ? 1 : 0,
      borderRadius: TAG_RADIUS,
      paddingLeft: padding.x,
      paddingRight: padding.x,
      paddingTop: padding.y,
      paddingBottom: padding.y,
    },
  };
}

// The last price's tag: the night ink reads on the ink-2 grey in both themes.
export const lastPriceColors = (t: Tokens): TagColors => ({ fill: t['ink-2'], ink: t.night });
// The tick from the axis to a tag's true level, between the axis and the tag (axis-tags.ts).
export const TAG_TICK = 5;

export const tagWidth = (text: string, t: Tokens) =>
  utils.calcTextWidth(text, t.fontSize, TAG_WEIGHT, t.font) + TAG_PADDING.x * 2;
export const tagHeight = (t: Tokens) => t.fontSize + TAG_PADDING.y * 2;

// Left to measure itself, the price axis widens by a few pixels when a bold plan or order tag appears, and the whole
// chart shifts. Its width is set instead, for a tag twice the highest price loaded and its tick.
const AXIS_MARGIN = 8;
// The legend starts under the chart's buy and sell buttons.
export const LEGEND_TOP = 52;
export function priceAxisWidth(chart: Chart, format: (price: number) => string, t: Tokens): number | null {
  const high = Math.max(...chart.getDataList().map((bar) => bar.high));
  return Number.isFinite(high) ? Math.ceil(tagWidth(format(high * 2), t)) + TAG_TICK + AXIS_MARGIN : null;
}

function chartStyles(t: Tokens): DeepPartial<Styles> {
  const text = { family: t.font, size: t.fontSize, color: t.muted, weight: 400 };
  const legend = { ...text, color: t['ink-2'] };
  const axis = { axisLine: { color: t.rule }, tickLine: { show: false }, tickText: text };
  const priceMark = { color: t.muted, textFamily: t.font, textSize: t.fontSize };
  const lastPrice = lastPriceColors(t);
  const crosshairDirection = {
    line: { color: t.muted, style: 'dashed' as const, dashedValue: [3, 3], size: 1 },
    text: { family: t.font, size: t.fontSize, color: t.ink, backgroundColor: t.raised, borderColor: t.rule },
  };
  return {
    // No grid: the price axis and the levels drawn say where the prices are.
    grid: { show: false },
    candle: {
      type: 'candle_solid',
      bar: {
        upColor: t['candle-up'],
        downColor: t['candle-down'],
        noChangeColor: t['candle-up'],
        upBorderColor: t['candle-up-line'],
        downBorderColor: t['candle-down-line'],
        noChangeBorderColor: t['candle-up-line'],
        upWickColor: t['candle-up-line'],
        downWickColor: t['candle-down-line'],
        noChangeWickColor: t['candle-up-line'],
      },
      priceMark: {
        high: priceMark,
        low: priceMark,
        // Its tag drawn by klinecharts on the lab's chart, with the others on the desk's (axis-tags.ts).
        last: {
          upColor: lastPrice.fill,
          downColor: lastPrice.fill,
          noChangeColor: lastPrice.fill,
          line: { style: 'dashed', dashedValue: [2, 3], size: 1 },
          text: { family: t.font, size: t.fontSize, color: lastPrice.ink, borderRadius: 2 },
        },
      },
      // No line of the candle under the cursor (time, open, high, low, close, volume): the axes and the last price say enough.
      tooltip: { showRule: 'none', title: { show: false }, legend, offsetTop: LEGEND_TOP },
      area: {
        lineColor: t['ink-2'],
        lineSize: DEFAULT_WIDTH,
        value: 'close',
        backgroundColor: [
          { offset: 0, color: withAlpha(t['ink-2'], ALPHA.area) },
          { offset: 1, color: withAlpha(t['ink-2'], 0) },
        ],
        point: { show: false },
      },
    },
    indicator: {
      // klinecharts' own defaults, before the desk's colours by role (indicator-catalog.ts) override them.
      lines: SERIES_COLORS.map((color) => ({ color: t[color], size: DEFAULT_WIDTH })),
      // The volume's greys, opaque: a bar's value is tagged on the axis in its colour (VOL, AO, RVOL).
      bars: [{ upColor: t['volume-up'], downColor: t['volume-down'], noChangeColor: t['volume-up'] }],
      // Each indicator's value of the day is tagged on its pane's axis by the desk, with the pane's other tags (axis-tags.ts).
      lastValueMark: { show: false },
      tooltip: { title: legend, legend, features: [] },
    },
    xAxis: axis,
    yAxis: axis,
    separator: { color: t.rule, size: 1, activeBackgroundColor: withAlpha(t.set, ALPHA.separatorActive) },
    crosshair: { horizontal: crosshairDirection, vertical: crosshairDirection },
    overlay: {
      point: {
        color: t.set,
        borderColor: t.night,
        borderSize: 1,
        radius: 4,
        activeColor: t.set,
        activeBorderColor: t.night,
        activeBorderSize: 1,
        activeRadius: 5,
      },
      // Free drawings in teal; the plan's cyan stays for the plan and the handles of what is selected.
      line: { color: t['series-4'], size: DEFAULT_WIDTH },
      rect: { color: withAlpha(t['series-4'], ALPHA.drawingFill), borderColor: t['series-4'] },
      polygon: { color: withAlpha(t['series-4'], ALPHA.drawingFill), borderColor: t['series-4'] },
      text: { family: t.font, size: t.fontSize, color: t.ink, backgroundColor: 'transparent' },
    },
  };
}
