import { registerIndicator, type Indicator, type IndicatorDrawParams, type IndicatorFigureStylesCallback, type KLineData } from 'klinecharts';
import { dateFormat } from '../format.ts';
import { barTimeZone } from './theme.ts';
import { isShare, type Bar, type Period } from '../../../shared/schemas.ts';
import { isIntraday } from '../../../shared/periods.ts';
import { API } from '../../../shared/api.ts';
import { getJson } from '../api.ts';
import { barsQuery, toKLine } from './bar-feed.ts';
import { CATALOG } from './indicator-catalog.ts';
import { isLineHidden, readExtend } from './indicator-extend.ts';
import { barStyle, withAlpha, type Tokens } from '../tokens.ts';
import { profileOn, rowHeight } from './volume-profile.ts';
import { fundamentalsOf, quarterAt } from './fundamentals.ts';
import { fearGreedPoints } from './fear-greed.ts';
import { fearGreedAt } from '../../../shared/fear-greed.ts';
import type { FundamentalQuarter, Fundamentals } from '../../../shared/schemas.ts';
import {
  adrFromDaily,
  averageDailyRange,
  averageTrueRange,
  bollingerBands,
  comparativeStrength,
  movingAverageConvergence,
  OPEN_PERIODS,
  parabolicSar,
  openLineStart,
  periodOpens,
  relativeStrength,
  relativeVolume,
  sessionVwap,
  williamsFractals,
  type OpenPeriod, elliottWaveOscillator, moneyFlowIndex, donchianChannel, distanceFromHigh, chaikinMoneyFlow,
  volatilityStops,
  adrDistance,
  previousOf,
  type PreviousOpen,
  type PeriodOpens,
} from '../../../shared/indicator-math.ts';
// `t` holds the theme's tokens here: the desk's text function under another name.
import { LOCALE } from '../../../shared/text.ts';

type Level = { value: number; color: string; visible: boolean };
// The design system's fill for a zone, an oscillator's band between its levels as the Bollinger channel: faint enough
// for the lines and the candles to stay in front.
const BAND_WASH = 0.08;
const LEVEL_DASH = [3, 3];
const OPEN_LABELS: Record<OpenPeriod | PreviousOpen, string> = { day: 'DO', week: 'WO', month: 'MO', year: 'YO', pday: 'PDO', pweek: 'PWO', pmonth: 'PMO', pyear: 'PYO' };
// The opens drawn, in the catalogue's line order: the periods', then the ones before, dashed.
const OPEN_KEYS: readonly (OpenPeriod | PreviousOpen)[] = [...OPEN_PERIODS, ...OPEN_PERIODS.map(previousOf)];
// As on TradingView, an open stops a little past the last candle, its name at the end of the line.
const OPEN_TAIL = 56;
const OPEN_LABEL_GAP = 6;
// The periods whose bars are a day or longer: the ADR reads them as they are.
// The diamond's half size, and its gap to the candle's wick, in pixels.
const DIAMOND = { half: 6, gap: 5 };
const PROFILE_WASH = { valueArea: 0.5, outside: 0.2 };
// Sellers in a lighter shade of their colour: one profile, its split still readable.
const SELLERS_SHADE = 0.55;

// The daily bars behind the ADR and the period opens of an intraday chart, once per stock and day: the broker's; without
// them, the ADR is worked out from the chart's own bars.
// ponytail: kept for the page's life, a new day needs a reload.
const dailyBars = new Map<string, Promise<KLineData[]>>();
function dailyOf(symbol: string): Promise<KLineData[]> {
  const cached = dailyBars.get(symbol);
  if (cached) return cached;
  const loading = getJson<Bar[]>(`${API.bars}?${barsQuery(symbol, '1D')}`).then((bars) => bars.map(toKLine));
  dailyBars.set(symbol, loading);
  loading.catch(() => dailyBars.delete(symbol));
  return loading;
}

// The daily bars of a stock listed so lately that they start on its first day, null for any other: the broker, asked for
// the ones before, answers that it has none. An error proves nothing, and may be asked again after a minute; an answer
// that is late counts once it has come. klinecharts holds every indicator until each has its values: a short wait, once.
const LISTING_WAIT_MS = 3_000;
const LISTING_RETRY_MS = 60_000;
const listingDays = new Map<string, Promise<KLineData[] | null>>();
function daysFromListing(symbol: string): Promise<KLineData[] | null> {
  const cached = listingDays.get(symbol);
  if (cached) return cached;
  const asked = dailyOf(symbol).then(async (days) => (days[0] && (await getJson<Bar[]>(`${API.bars}?${barsQuery(symbol, '1D', days[0].timestamp)}`)).length === 0 ? days : null));
  const inTime = Promise.race([asked, new Promise<null>((resolve) => setTimeout(() => resolve(null), LISTING_WAIT_MS))]);
  listingDays.set(symbol, inTime);
  asked.then(
    () => listingDays.set(symbol, asked),
    () => setTimeout(() => listingDays.delete(symbol), LISTING_RETRY_MS),
  );
  return inTime;
}

// The period opens of a chart. The daily bars go back two years: only a stock listed since lacks the open of this year
// or of the last one, so the broker is asked for nothing more on the others.
async function opensOf(dataList: KLineData[], symbol: string, period: Period): Promise<PeriodOpens[]> {
  const opens = periodOpens(dataList, !isIntraday(period) ? [] : await dailyOf(symbol).catch(() => []));
  const last = opens.at(-1);
  if (!last || (last.year !== undefined && last.pyear !== undefined) || !isShare(symbol)) return opens;
  const days = await daysFromListing(symbol).catch(() => null);
  return days ? periodOpens(dataList, days, true) : opens;
}

// The stock's volatility now, in price, as the ATR and ADR indicators read it at their default lengths: the ATR of the
// unit shown, the ADR of the daily bars on an intraday chart; null while too few bars.
export async function volatilityNow(dataList: KLineData[], symbol: string, period: Period): Promise<{ atr: number | null; adr: number | null }> {
  const atr = averageTrueRange(dataList, CATALOG.ATR.defaults[0]!).at(-1)?.atr ?? null;
  const days = !isIntraday(period) ? dataList : await dailyOf(symbol).catch(() => dataList);
  const adrPct = averageDailyRange(days, CATALOG.ADR.defaults[0]!).at(-1)?.adr;
  const close = dataList.at(-1)?.close;
  return { atr, adr: adrPct === undefined || close === undefined ? null : (adrPct / 100) * close };
}

// A benchmark's bars for a comparative strength, of the chart's unit of time, read again after a minute: the last bar
// moves with the market.
const BENCHMARK_FRESH_MS = 60_000;
const benchmarkBars = new Map<string, { at: number; bars: Promise<KLineData[]> }>();
function benchmarkOf(symbol: string, period: Period): Promise<KLineData[]> {
  const key = `${symbol}|${period}`;
  const cached = benchmarkBars.get(key);
  if (cached && Date.now() - cached.at < BENCHMARK_FRESH_MS) return cached.bars;
  const bars = getJson<Bar[]>(`${API.bars}?${barsQuery(symbol, period)}`).then((list) => list.map(toKLine));
  benchmarkBars.set(key, { at: Date.now(), bars });
  bars.catch(() => benchmarkBars.delete(key));
  return bars;
}

// The design system's levels for every oscillator, after TradingView's RSI: each level dashed in its colour, the zone
// between the outer two washed in the colour of the main line, under the lines. Nothing once folded to the legend.
export function drawLevels<D, C, E>({ ctx, indicator, bounding, yAxis }: IndicatorDrawParams<D, C, E>, fallback: { levels: Level[]; color: string }) {
  const extend = readExtend(indicator);
  if (extend.collapsed) return false;
  const levels = extend.levels ?? fallback.levels;
  const outer = levels[0];
  const inner = levels.at(-1);
  // The colour as chosen, even with the main line unticked.
  const color = extend.colors[0] ?? fallback.color;
  if (levels.length > 1 && outer?.visible && inner?.visible) {
    const top = yAxis.convertToPixel(outer.value);
    ctx.fillStyle = withAlpha(color, BAND_WASH);
    ctx.fillRect(0, top, bounding.width, yAxis.convertToPixel(inner.value) - top);
  }
  ctx.lineWidth = 1;
  ctx.setLineDash(LEVEL_DASH);
  for (const level of levels) {
    if (!level.visible) continue;
    const y = Math.round(yAxis.convertToPixel(level.value)) + 0.5;
    ctx.strokeStyle = level.color;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(bounding.width, y);
    ctx.stroke();
  }
  ctx.setLineDash([]);
  return false;
}

// The colour and width the trader chose for a line, as the desk passed them in the indicator's styles.
const lineStyle = (indicator: Pick<Indicator, 'styles'>, index: number, fallback: string) => {
  const line = (indicator.styles?.lines as { color?: string; size?: number; style?: string; dashedValue?: number[] }[] | undefined)?.[index];
  return { color: line?.color ?? fallback, size: line?.size ?? 1, dash: line?.style === 'dashed' ? (line.dashedValue ?? [6, 4]) : null };
};

// A fundamental from the engine, drawn as on TradingView: the quarter's figures priced at each bar, so the line moves
// with the price and steps at each quarter. `area`: the line washed down to the floor, for a yield. `points`: a dot at
// each quarter's first bar, with the value, its change on the quarter before and the month, where the bars leave room. Nothing without the stock's fundamentals
// (no ISIN, no key), the pane says so by its empty legend.
const QUARTER_DOT = 3.5;
const LABEL_GAP = 10;
const LABEL_MIN_SPACE = 8;
const AREA_WASH = 0.2;
const MONTH_YEAR = dateFormat({ month: 'short', year: '2-digit' });
// For a bar of a day or more (barTimeZone).
const DAY_BAR_MONTH_YEAR = dateFormat({ timeZone: 'UTC', month: 'short', year: '2-digit' });
// `change`: how a quarter's label tells its move from the one before, in % of it or in points (for a figure itself in %).
// `zero`: a dashed line at zero, for a figure that can turn negative; `guide`, one at another value the figure is read
// against (the rule of 40's 40).
type FundamentalLook = { area?: boolean; points?: boolean; change?: 'pct' | 'pts'; zero?: boolean; guide?: number };
// Only the last quarters on screen carry their label: the dots say the others.
const LABELLED_QUARTERS = 4;
const ZERO_DASH = [3, 4];

// The price that prices a bar's ratios, in the statements' currency: the bar's own close on a chart in that currency,
// else the main listing's last close at or before the bar; null before the first close known.
function priceAt(all: Fundamentals, bar: KLineData): number | null {
  if (all.chartPriced) return bar.close;
  const closes = all.closes ?? [];
  let low = 0;
  let high = closes.length - 1;
  let found: number | null = null;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (closes[mid]!.time <= bar.timestamp) {
      found = closes[mid]!.close;
      low = mid + 1;
    } else high = mid - 1;
  }
  return found;
}
type FundamentalPoint = { v?: number; q?: string };

function registerFundamental(
  t: Tokens,
  name: string,
  title: string,
  precision: number,
  look: FundamentalLook,
  value: (quarter: FundamentalQuarter, bar: KLineData, all: Fundamentals) => number | null,
): void {
  const figure = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: precision, minimumFractionDigits: precision });
  const change = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 1, signDisplay: 'always' });
  registerIndicator<FundamentalPoint>({
    name,
    shortName: title,
    precision,
    figures: [{ key: 'v', title: `${title}: `, type: 'line' }],
    calc: async (dataList, indicator) => {
      const all = await fundamentalsOf(readExtend(indicator).symbol);
      if (!all) return dataList.map(() => ({}));
      const steps: FundamentalPoint[] = dataList.map((bar) => {
        const quarter = quarterAt(all.quarters, bar.timestamp);
        const v = quarter ? value(quarter, bar, all) : null;
        return v === null || !quarter ? {} : { v, q: quarter.period };
      });
      return steps;
    },
    draw: ({ ctx, chart, indicator, bounding, xAxis, yAxis }) => {
      const extend = readExtend(indicator);
      if (extend.collapsed || isLineHidden(extend, 0)) return false;
      const color = lineStyle(indicator, 0, extend.colors[0] ?? t.ink).color;
      const { from, to } = chart.getVisibleRange();
      const result = indicator.result as FundamentalPoint[];
      const first = Math.max(0, from - 1);
      const last = Math.min(result.length - 1, to + 1);
      if (look.area) {
        ctx.fillStyle = withAlpha(color, AREA_WASH);
        ctx.beginPath();
        let open = false;
        for (let i = first; i <= last; i++) {
          const v = result[i]?.v;
          const x = xAxis.convertToPixel(i);
          if (v === undefined) {
            if (open) {
              ctx.lineTo(xAxis.convertToPixel(i - 1), bounding.height);
              ctx.closePath();
              ctx.fill();
              ctx.beginPath();
              open = false;
            }
            continue;
          }
          const y = yAxis.convertToPixel(v);
          if (!open) {
            ctx.moveTo(x, bounding.height);
            open = true;
          }
          ctx.lineTo(x, y);
        }
        if (open) {
          ctx.lineTo(xAxis.convertToPixel(last), bounding.height);
          ctx.closePath();
          ctx.fill();
        }
      }
      const guide = look.zero ? 0 : look.guide;
      if (guide !== undefined) {
        const zero = yAxis.convertToPixel(guide);
        if (zero > 0 && zero < bounding.height) {
          ctx.save();
          ctx.strokeStyle = withAlpha(t['ink-2'], 0.5);
          ctx.lineWidth = 1;
          ctx.setLineDash(ZERO_DASH);
          ctx.beginPath();
          ctx.moveTo(0, zero);
          ctx.lineTo(bounding.width, zero);
          ctx.stroke();
          ctx.restore();
        }
      }
      ctx.font = `${t.fontSize}px ${t.font}`;
      if (!look.points) return false;
      const bars = chart.getDataList();
      const monthYear = barTimeZone(chart.getPeriod()?.type) === 'UTC' ? DAY_BAR_MONTH_YEAR : MONTH_YEAR;
      ctx.textAlign = 'center';
      ctx.lineJoin = 'round';
      // The first bar of each quarter on screen, the last few of them labelled.
      const starts: number[] = [];
      for (let i = Math.max(1, first); i <= last; i++) {
        const point = result[i];
        if (point?.v !== undefined && point.q !== undefined && point.q !== result[i - 1]?.q) starts.push(i);
      }
      const labelled = new Set(starts.slice(-LABELLED_QUARTERS));
      let labelledUpTo = -Infinity;
      for (const i of starts) {
        const point = result[i]!;
        const x = xAxis.convertToPixel(i);
        const y = yAxis.convertToPixel(point.v!);
        ctx.beginPath();
        ctx.arc(x, y, QUARTER_DOT, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = t.night;
        ctx.stroke();
        if (!labelled.has(i)) continue;
        // The label above the dot in the lower half of the pane, below it in the upper one; none where it would run
        // into the one before.
        const previous = previousQuarterValue(result, i);
        const moved =
          previous === null ? '' : look.change === 'pts' ? ` (${change.format(point.v! - previous)} pt)` : previous !== 0 ? ` (${change.format((point.v! / previous - 1) * 100)}%)` : '';
        const lines = [`${figure.format(point.v!)}${moved}`, monthYear.format(bars[i]?.timestamp ?? 0)];
        const width = Math.max(...lines.map((line) => ctx.measureText(line).width));
        if (x - width / 2 < labelledUpTo + LABEL_MIN_SPACE) continue;
        labelledUpTo = x + width / 2;
        const above = y > bounding.height / 2;
        ctx.textBaseline = above ? 'bottom' : 'top';
        lines.forEach((line, n) => {
          const lineY = above ? y - LABEL_GAP - (lines.length - 1 - n) * (t.fontSize + 2) : y + LABEL_GAP + n * (t.fontSize + 2);
          ctx.lineWidth = 3;
          ctx.strokeStyle = t.night;
          ctx.strokeText(line, x, lineY);
          ctx.fillStyle = t.ink;
          ctx.fillText(line, x, lineY);
        });
      }
      return false;
    },
  });
}

// The value of the quarter before the one starting at `i`, at its own first bar.
function previousQuarterValue(result: FundamentalPoint[], i: number): number | null {
  const quarter = result[i]?.q;
  let j = i - 1;
  while (j >= 0 && (result[j]?.q === undefined || result[j]?.q === quarter)) j--;
  if (j < 0) return null;
  const previous = result[j]!.q;
  while (j > 0 && result[j - 1]?.q === previous) j--;
  return result[j]?.v ?? null;
}

// A histogram bar in its sign's colour (use-indicators.ts): full while it grows away from zero, dimmed as it shrinks back.
function signBar<K extends string>(key: K): IndicatorFigureStylesCallback<Partial<Record<K, number>>> {
  return ({ data, indicator, defaultStyles }) => {
    const now = data.current?.[key] ?? 0;
    const before = data.prev?.[key] ?? 0;
    const bars = { ...defaultStyles!.bars[0]!, ...indicator.styles?.bars?.[0] };
    const color = now > 0 ? bars.upColor : now < 0 ? bars.downColor : bars.noChangeColor;
    return barStyle(color, Math.abs(now) < Math.abs(before));
  };
}

// The HLC area's band, under the line of the closes: each bar's range from its high to its low, the wicks a line loses.
export const HLC_BAND = 'HLC_BAND';
const HLC_BAND_ALPHA = 0.16;

export function registerCustomIndicators(t: Tokens): void {
  registerIndicator<{ high: number; low: number }>({
    name: HLC_BAND,
    shortName: '',
    // The figures carry no drawing of their own: they put the highs and lows in the price scale, which a line chart
    // fits to the closes alone.
    figures: [{ key: 'high' }, { key: 'low' }],
    calc: (dataList) => dataList.map(({ high, low }) => ({ high, low })),
    createTooltipDataSource: () => ({ name: '', calcParamsText: '', features: [], legends: [] }),
    draw: ({ ctx, chart, xAxis, yAxis }) => {
      const data = chart.getDataList();
      const { from, to } = chart.getVisibleRange();
      if (to <= from) return true;
      ctx.beginPath();
      for (let i = from; i < to; i++) ctx.lineTo(xAxis.convertToPixel(i), yAxis.convertToPixel(data[i]!.high));
      for (let i = to - 1; i >= from; i--) ctx.lineTo(xAxis.convertToPixel(i), yAxis.convertToPixel(data[i]!.low));
      ctx.closePath();
      ctx.fillStyle = withAlpha(t['ink-2'], HLC_BAND_ALPHA);
      ctx.fill();
      return true;
    },
  });

  // Each ratio follows the price day by day: the bar's close when the chart quotes the stock in the statements'
  // currency, the main listing's close of that day otherwise (a listing in another currency); the quarter's own figure
  // when no close is known.
  registerFundamental(t, 'PE', 'P/E', 1, {}, (quarter, bar, all) => {
    const price = priceAt(all, bar);
    return price === null ? quarter.pe : quarter.epsTtm !== null && quarter.epsTtm > 0 ? price / quarter.epsTtm : null;
  });
  registerFundamental(t, 'FCFY', 'FCF %', 2, { area: true, points: true, change: 'pts' }, (quarter, bar, all) => {
    const price = priceAt(all, bar);
    const cap = price !== null && quarter.shares ? price * quarter.shares : null;
    return cap === null ? quarter.fcfYieldPct : quarter.fcfTtm !== null && cap > 0 ? (quarter.fcfTtm / cap) * 100 : null;
  });
  // The business itself, not its price: the quarter's figure, held until the next report.
  registerFundamental(t, 'REVG', 'Revenue %', 1, { points: true, change: 'pts', zero: true }, (quarter) => quarter.revenueGrowthPct);
  registerFundamental(t, 'REVQ', 'Qtr revenue %', 1, { points: true, change: 'pts', zero: true }, (quarter) => quarter.quarterGrowthPct);
  registerFundamental(t, 'REVQQ', 'QoQ revenue %', 1, { points: true, change: 'pts', zero: true }, (quarter) => quarter.sequentialGrowthPct);
  registerFundamental(t, 'PS', 'P/S', 1, { points: true }, (quarter, bar, all) => {
    const price = priceAt(all, bar);
    const cap = price !== null && quarter.shares ? price * quarter.shares : null;
    return cap === null ? quarter.ps : quarter.revenueTtm !== null && quarter.revenueTtm > 0 ? cap / quarter.revenueTtm : null;
  });
  registerFundamental(t, 'GM', 'Gross margin %', 1, { points: true, change: 'pts' }, (quarter) => quarter.grossMarginPct);
  registerFundamental(t, 'FCFM', 'FCF margin %', 1, { points: true, change: 'pts', zero: true }, (quarter) => quarter.fcfMarginPct);
  registerFundamental(t, 'R40', 'Rule of 40', 0, { points: true, change: 'pts', guide: 40 }, (quarter) => quarter.ruleOf40);
  registerFundamental(t, 'OPM', 'Op. margin %', 1, { points: true, change: 'pts', zero: true }, (quarter) => quarter.operatingMarginPct);
  // In millions: buybacks bring it down, shares given or issued push it up.
  registerFundamental(t, 'SHARES', 'Shares (M)', 1, { area: true, points: true }, (quarter) => quarter.shares);
  registerFundamental(t, 'EVEBITDA', 'EV/EBITDA', 1, { points: true }, (quarter, bar, all) => {
    const price = priceAt(all, bar);
    const cap = price !== null && quarter.shares ? price * quarter.shares : null;
    if (cap === null || quarter.netDebt === null) return quarter.evEbitda;
    return quarter.ebitdaTtm !== null && quarter.ebitdaTtm > 0 ? (cap + quarter.netDebt) / quarter.ebitdaTtm : null;
  });

  registerIndicator<{ vwap: number }>({
    name: 'VWAP',
    shortName: 'VWAP',
    series: 'price',
    precision: 2,
    figures: [{ key: 'vwap', title: 'VWAP: ', type: 'line' }],
    calc: (dataList) => sessionVwap(dataList),
  });

  registerIndicator<{ rvol?: number }, number>({
    name: 'RVOL',
    shortName: 'RVOL',
    calcParams: [...CATALOG.RVOL.defaults],
    precision: 2,
    figures: [{ key: 'rvol', title: 'RVOL: ', type: 'bar', baseValue: 0 }],
    calc: (dataList, indicator) => relativeVolume(dataList, indicator.calcParams[0]!, isIntraday(readExtend(indicator).period)),
  });

  registerIndicator<{ rs?: number; rsMa?: number }, number>({
    name: 'RS',
    shortName: 'RS',
    calcParams: [...CATALOG.RS.defaults],
    precision: 4,
    figures: [
      { key: 'rs', title: 'RS: ', type: 'line' },
      { key: 'rsMa', title: `Average: `, type: 'line' },
    ],
    calc: async (dataList, indicator) => {
      const { benchmark, period } = readExtend(indicator);
      const bars = benchmark ? await benchmarkOf(benchmark, period).catch(() => []) : [];
      return comparativeStrength(dataList, bars, indicator.calcParams[0]!);
    },
  });

  // The crypto Fear & Greed Index at each bar's close, from the engine; nothing where it is unknown.
  registerIndicator<{ fng?: number }>({
    name: 'FNG',
    shortName: CATALOG.FNG.short,
    precision: 0,
    minValue: 0,
    maxValue: 100,
    figures: [{ key: 'fng', title: 'F&G: ', type: 'line' }],
    calc: async (dataList) => {
      const points = await fearGreedPoints();
      return points ? fearGreedAt(points, dataList).map((fng) => (fng === null ? {} : { fng })) : dataList.map(() => ({}));
    },
  });

  registerIndicator<{ atr?: number }, number>({
    name: 'ATR',
    shortName: 'ATR',
    calcParams: [...CATALOG.ATR.defaults],
    precision: 2,
    figures: [{ key: 'atr', title: 'ATR: ', type: 'line' }],
    calc: (dataList, indicator) => averageTrueRange(dataList, indicator.calcParams[0]!),
  });

  registerIndicator<{ adr?: number }, number>({
    name: 'ADR',
    shortName: 'ADR %',
    calcParams: [...CATALOG.ADR.defaults],
    precision: 2,
    figures: [{ key: 'adr', title: 'ADR %: ', type: 'line' }],
    calc: async (dataList, indicator) => {
      const length = indicator.calcParams[0]!;
      const { symbol, period } = readExtend(indicator);
      if (!isIntraday(period)) return averageDailyRange(dataList, length);
      const daily = await dailyOf(symbol).catch(() => null);
      return daily ? adrFromDaily(dataList, daily, length) : averageDailyRange(dataList, length);
    },
  });

  // Stop lines at a multiple of the volatility, on the price: the ATR of the unit shown, or the ADR, read from the daily
  // bars on an intraday chart as the ADR itself.
  registerIndicator<{ long?: number; short?: number }, number>({
    name: 'VOLSTOP',
    shortName: 'Stop',
    series: 'price',
    calcParams: [...CATALOG.VOLSTOP.defaults],
    precision: 2,
    figures: [
      { key: 'long', title: `Long stop: `, type: 'line' },
      { key: 'short', title: `Short stop: `, type: 'line' },
    ],
    calc: async (dataList, indicator) => {
      const [measure, length, multiple] = indicator.calcParams as [number, number, number];
      if (measure === 0) return volatilityStops(dataList, averageTrueRange(dataList, length).map((r) => r.atr), multiple);
      const { symbol, period } = readExtend(indicator);
      const daily = !isIntraday(period) ? null : await dailyOf(symbol).catch(() => null);
      const adr = daily ? adrFromDaily(dataList, daily, length) : averageDailyRange(dataList, length);
      return volatilityStops(dataList, adrDistance(dataList, adr), multiple);
    },
  });

  // Replaces klinecharts' RSI with TradingView's: Wilder smoothing, its moving average, the band between the outer
  // levels shaded in the RSI's colour, each level dashed.
  registerIndicator<{ rsi?: number; rsiMa?: number }, number>({
    name: 'RSI',
    shortName: 'RSI',
    calcParams: [...CATALOG.RSI.defaults],
    precision: 2,
    minValue: 0,
    maxValue: 100,
    figures: [
      { key: 'rsi', title: 'RSI: ', type: 'line' },
      { key: 'rsiMa', title: `Average: `, type: 'line' },
    ],
    calc: (dataList, indicator) => {
      const [length, smoothing] = indicator.calcParams as [number, number];
      return relativeStrength(dataList, length, smoothing);
    },
    draw: (params) => drawLevels(params, { levels: [], color: t['ink-2'] }),
  });

  // The Money Flow Index, a volume-weighted RSI on its own pane, its levels drawn as the RSI's.
  registerIndicator<{ mfi?: number }, number>({
    name: 'MFI',
    shortName: 'MFI',
    calcParams: [...CATALOG.MFI.defaults],
    precision: 2,
    minValue: 0,
    maxValue: 100,
    figures: [{ key: 'mfi', title: 'MFI: ', type: 'line' }],
    calc: (dataList, indicator) => moneyFlowIndex(dataList, indicator.calcParams[0]!),
    draw: (params) => drawLevels(params, { levels: [], color: t['ink-2'] }),
  });

  // Replaces klinecharts' MACD with TradingView's: its histogram is MACD less signal, not twice that, full while it
  // grows away from zero and dimmed as it shrinks back (signBar), in the sign's inks rather than klinecharts' greys.
  registerIndicator<{ dif?: number; dea?: number; macd?: number }, number>({
    name: 'MACD',
    shortName: 'MACD',
    calcParams: [...CATALOG.MACD.defaults],
    figures: [
      { key: 'dif', title: 'MACD: ', type: 'line' },
      { key: 'dea', title: `Signal: `, type: 'line' },
      {
        key: 'macd',
        title: `Histogram: `,
        type: 'bar',
        baseValue: 0,
        styles: signBar('macd'),
      },
    ],
    calc: (dataList, indicator) => {
      const [fast, slow, signal] = indicator.calcParams as [number, number, number];
      return movingAverageConvergence(dataList, fast, slow, signal);
    },
  });

  // Replaces klinecharts' Awesome Oscillator, for the same bars as the MACD's: the EWO's formula, on the median price.
  registerIndicator<{ ao?: number }, number>({
    name: 'AO',
    shortName: 'AO',
    calcParams: [...CATALOG.AO.defaults],
    precision: 2,
    figures: [{ key: 'ao', title: 'AO: ', type: 'bar', baseValue: 0, styles: signBar('ao') }],
    calc: (dataList, indicator) => {
      const [fast, slow] = indicator.calcParams as [number, number];
      return elliottWaveOscillator(dataList.map((bar) => ({ ...bar, close: (bar.high + bar.low) / 2 })), fast, slow).map(({ ewo }) => (ewo === undefined ? {} : { ao: ewo }));
    },
  });

  // The Elliott Wave Oscillator: a histogram in the sign's colours, full while the bar grows away from zero, dimmed as
  // it shrinks back, as the MACD's.
  registerIndicator<{ ewo?: number; upper?: number; lower?: number }, number>({
    name: 'EWO',
    shortName: 'EWO',
    calcParams: [...CATALOG.EWO.defaults],
    precision: 2,
    figures: [
      {
        key: 'ewo',
        title: 'EWO: ',
        type: 'bar',
        baseValue: 0,
        styles: signBar('ewo'),
      },
      {
        key: 'upper',
        title: `Upper band: `,
        type: 'line',
        styles: ({ indicator, defaultStyles }) => ({ ...defaultStyles!.lines[0]!, ...indicator.styles?.lines?.[0], style: 'dashed', dashedValue: [4, 4] }),
      },
      {
        key: 'lower',
        title: `Lower band: `,
        type: 'line',
        styles: ({ indicator, defaultStyles }) => ({ ...defaultStyles!.lines[1]!, ...indicator.styles?.lines?.[1], style: 'dashed', dashedValue: [4, 4] }),
      },
    ],
    calc: (dataList, indicator) => {
      const [fast, slow, window, pct] = indicator.calcParams as [number, number, number, number];
      return elliottWaveOscillator(dataList, fast, slow, window, pct);
    },
  });

  // Donchian's channel on the price: the range's edges and its middle.
  registerIndicator<{ upper?: number; middle?: number; lower?: number }, number>({
    name: 'DONCH',
    shortName: 'Donchian',
    series: 'price',
    calcParams: [...CATALOG.DONCH.defaults],
    precision: 2,
    figures: [
      { key: 'upper', title: `Upper: `, type: 'line' },
      { key: 'middle', title: `Middle: `, type: 'line' },
      { key: 'lower', title: `Lower: `, type: 'line' },
    ],
    calc: (dataList, indicator) => donchianChannel(dataList, indicator.calcParams[0]!),
  });

  // The close under the highest high of the window, in percent.
  registerIndicator<{ dist?: number }, number>({
    name: 'DISTHIGH',
    shortName: 'D·PH',
    calcParams: [...CATALOG.DISTHIGH.defaults],
    precision: 1,
    figures: [{ key: 'dist', title: '%: ', type: 'line' }],
    calc: (dataList, indicator) => distanceFromHigh(dataList, indicator.calcParams[0]!),
  });

  // Chaikin's money flow, between −1 and 1.
  registerIndicator<{ cmf?: number }, number>({
    name: 'CMF',
    shortName: 'CMF',
    calcParams: [...CATALOG.CMF.defaults],
    precision: 3,
    figures: [{ key: 'cmf', title: 'CMF: ', type: 'line' }],
    calc: (dataList, indicator) => chaikinMoneyFlow(dataList, indicator.calcParams[0]!),
  });

  // Replaces klinecharts' parabolic SAR, whose factor starts a step too high after each turn, with TradingView's. Its
  // settings in hundredths, as klinecharts' were.
  registerIndicator<{ sar?: number }, number>({
    name: 'SAR',
    shortName: 'SAR',
    series: 'price',
    calcParams: [...CATALOG.SAR.defaults],
    precision: 2,
    figures: [
      {
        key: 'sar',
        title: 'SAR: ',
        type: 'circle',
        styles: ({ indicator, defaultStyles }) => ({ color: indicator.styles?.circles?.[0]?.upColor ?? defaultStyles!.circles[0]!.upColor }),
      },
    ],
    calc: (dataList, indicator) => {
      const [start, step, maximum] = (indicator.calcParams as [number, number, number]).map((hundredths) => hundredths / 100) as [number, number, number];
      return parabolicSar(dataList, start, step, maximum);
    },
  });

  // TradingView's visible range volume profile: the volume traded at each price over the candles on screen, against the
  // right edge, the value area stronger than the rest, the point of control solid in its own colour.
  registerIndicator<Record<string, never>, number>({
    name: 'VRVP',
    shortName: 'Volume profile',
    series: 'price',
    calcParams: [...CATALOG.VRVP.defaults],
    figures: [],
    calc: (dataList) => dataList.map(() => ({})),
    draw: ({ ctx, chart, indicator, bounding, yAxis }) => {
      const drawn = profileOn(chart, indicator, bounding.width);
      if (!drawn) return false;
      const { profile, widths, pocShown } = drawn;
      const [buying, selling, poc] = readExtend(indicator).colors as [string, string, string];
      profile.up.forEach((_, r) => {
        const { bought: boughtWidth, sold: soldWidth } = widths(r);
        if (boughtWidth + soldWidth === 0) return;
        const top = yAxis.convertToPixel(profile.low + (r + 1) * profile.step);
        const bottom = yAxis.convertToPixel(profile.low + r * profile.step);
        const height = rowHeight(bottom - top);
        const inArea = r >= profile.valueArea[0] && r <= profile.valueArea[1];
        const alpha = inArea ? PROFILE_WASH.valueArea : PROFILE_WASH.outside;
        const left = bounding.width - boughtWidth - soldWidth;
        if (pocShown && r === profile.poc) {
          ctx.fillStyle = poc;
          ctx.fillRect(left, top, boughtWidth + soldWidth, Math.max(1, height));
          return;
        }
        ctx.fillStyle = withAlpha(buying, alpha);
        ctx.fillRect(left, top, boughtWidth, height);
        ctx.fillStyle = withAlpha(selling, alpha * SELLERS_SHADE);
        ctx.fillRect(left + boughtWidth, top, soldWidth, height);
      });
      return false;
    },
  });

  // Replaces klinecharts' Bollinger bands to tint the channel between them, in the upper band's colour.
  registerIndicator<{ up?: number; mid?: number; dn?: number }, number>({
    name: 'BOLL',
    shortName: 'BB',
    series: 'price',
    calcParams: [...CATALOG.BOLL.defaults],
    precision: 2,
    figures: [
      { key: 'up', title: `Upper: `, type: 'line' },
      { key: 'mid', title: `Middle: `, type: 'line' },
      { key: 'dn', title: `Lower: `, type: 'line' },
    ],
    calc: (dataList, indicator) => {
      const [length, deviations] = indicator.calcParams as [number, number];
      return bollingerBands(dataList, length, deviations);
    },
    draw: ({ ctx, chart, indicator, xAxis, yAxis }) => {
      const extend = readExtend(indicator);
      // The channel needs both bands.
      if (isLineHidden(extend, 0) || isLineHidden(extend, 2)) return false;
      const { from, to } = chart.getVisibleRange();
      const shown = indicator.result
        .map((band, i) => ({ ...band, i }))
        .slice(Math.max(0, from - 1), to + 1)
        .filter((band): band is { up: number; dn: number; i: number } => band.up !== undefined && band.dn !== undefined);
      if (shown.length < 2) return false;
      ctx.fillStyle = withAlpha(extend.colors[0]!, BAND_WASH);
      ctx.beginPath();
      for (const { up, i } of shown) ctx.lineTo(xAxis.convertToPixel(i), yAxis.convertToPixel(up));
      for (const { dn, i } of shown.toReversed()) ctx.lineTo(xAxis.convertToPixel(i), yAxis.convertToPixel(dn));
      ctx.closePath();
      ctx.fill();
      return false;
    },
  });

  // Williams fractals as TradingView draws them: a diamond above each fractal high, one below each fractal low.
  registerIndicator<{ high?: number; low?: number }, number>({
    name: 'FRACTALS',
    shortName: 'Fractals',
    series: 'price',
    calcParams: [...CATALOG.FRACTALS.defaults],
    figures: [],
    calc: (dataList, indicator) => williamsFractals(dataList, indicator.calcParams[0]!),
    draw: ({ ctx, chart, indicator, xAxis, yAxis }) => {
      const extend = readExtend(indicator);
      const [highs, lows] = extend.colors as [string, string];
      const shown = (line: number) => !isLineHidden(extend, line);
      const diamond = (x: number, y: number, color: string) => {
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.moveTo(x, y - DIAMOND.half);
        ctx.lineTo(x + DIAMOND.half, y);
        ctx.lineTo(x, y + DIAMOND.half);
        ctx.lineTo(x - DIAMOND.half, y);
        ctx.closePath();
        ctx.fill();
      };
      const { from, to } = chart.getVisibleRange();
      for (let i = from; i < to; i++) {
        const fractal = indicator.result[i];
        const x = xAxis.convertToPixel(i);
        if (fractal?.high !== undefined && shown(0)) diamond(x, yAxis.convertToPixel(fractal.high) - DIAMOND.gap - DIAMOND.half, highs);
        if (fractal?.low !== undefined && shown(1)) diamond(x, yAxis.convertToPixel(fractal.low) + DIAMOND.gap + DIAMOND.half, lows);
      }
      return false;
    },
  });

  // DO, WO, MO, YO: the current open of the day, week, month and year, each drawn from the start of its period to a
  // little past the last candle, with its label; the opens before from the start of the period they happened in. A
  // period no longer than a bar (the day open on a daily chart) is left out.
  // No figures: the price axis follows the candles alone, a year's open far from the price leaves the screen rather
  // than squashing them (as the account's lines do); the labels on the lines say the values.
  registerIndicator<PeriodOpens>({
    name: 'DWMYO',
    shortName: 'Opens',
    series: 'price',
    precision: 2,
    figures: [],
    calc: async (dataList, indicator) => {
      const { symbol, period } = readExtend(indicator);
      return opensOf(dataList, symbol, period);
    },
    draw: ({ ctx, chart, indicator, bounding, xAxis, yAxis }) => {
      const { from, to } = chart.getVisibleRange();
      const half = chart.getBarSpace().halfGapBar;
      const result = indicator.result;
      const last = result.length - 1;
      const end = Math.min(xAxis.convertToPixel(last) + OPEN_TAIL, bounding.width);
      ctx.font = `${t.fontSize}px ${t.font}`;
      ctx.textBaseline = 'bottom';
      ctx.textAlign = 'right';
      // The labels tile leftwards from the lines' end: two opens at one height (a week and a month opened on the same
      // bar, one line over the other) read side by side instead of one over the other.
      const placed: { y: number; left: number }[] = [];
      OPEN_KEYS.forEach((key, index) => {
        // The open before goes with the current one: known a period later, it says less of how long the period lasts.
        const period = OPEN_PERIODS[index % OPEN_PERIODS.length]!;
        const changes = (i: number) => i === 0 || result[i]?.[period] !== result[i - 1]?.[period];
        let groups = 0;
        for (let i = from; i < to; i++) if (changes(i)) groups++;
        const value = result[last]?.[key];
        if (groups >= to - from || value === undefined) return;
        const { color, size, dash } = lineStyle(indicator, index, t['ink-2']);
        // Off in the settings: its colour cleared by the hook.
        if (color === 'transparent') return;
        const start = openLineStart(result, key, last);
        const y = Math.round(yAxis.convertToPixel(value)) + 0.5;
        ctx.strokeStyle = color;
        ctx.lineWidth = size;
        // The trader's dash, else the opens before dashed to tell them from the current ones.
        ctx.setLineDash(dash ?? (key.startsWith('p') ? [4, 3] : []));
        ctx.beginPath();
        ctx.moveTo(Math.max(0, xAxis.convertToPixel(start) - half), y);
        ctx.lineTo(end, y);
        ctx.stroke();
        ctx.setLineDash([]);
        const label = OPEN_LABELS[key];
        const right = Math.min(end, ...placed.filter((p) => Math.abs(p.y - y) < t.fontSize - 2).map((p) => p.left - OPEN_LABEL_GAP));
        placed.push({ y, left: right - ctx.measureText(label).width });
        ctx.fillStyle = color;
        ctx.fillText(label, right, y - 2);
      });
      return true;
    },
  });
}
