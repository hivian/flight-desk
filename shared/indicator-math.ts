import { mondayOfDay, deskDay, zonedParts } from './time.ts';
// The indicators the desk draws itself, those klinecharts lacks and those it does differently (TradingView's RSI and
// Bollinger), as plain functions over the bars so they can be checked without a canvas.
type Candle = { timestamp: number; high: number; low: number; close: number; volume?: number };

// Days are the desk's (shared/time.ts): from Europe or America a regular session falls within one.
// ponytail: from Asia a US session crosses midnight and splits in two; key days by the exchange's zone if that matters.


// Volume-weighted average price, starting over each desk's day: the reference price of the session.
export function sessionVwap(candles: readonly Candle[]): { vwap: number }[] {
  let day = '';
  let priceVolume = 0;
  let volume = 0;
  return candles.map((candle) => {
    const today = deskDay(candle.timestamp);
    if (today !== day) {
      day = today;
      priceVolume = 0;
      volume = 0;
    }
    const typical = (candle.high + candle.low + candle.close) / 3;
    priceVolume += typical * (candle.volume ?? 0);
    volume += candle.volume ?? 0;
    return { vwap: volume > 0 ? priceVolume / volume : typical };
  });
}

// Average true range, Wilder's smoothing: what a bar usually covers, gaps included.
export function averageTrueRange(candles: readonly Candle[], length: number): { atr?: number }[] {
  let atr: number | undefined;
  let sum = 0;
  return candles.map((candle, i) => {
    const previous = candles[i - 1]?.close ?? candle.close;
    const range = Math.max(candle.high - candle.low, Math.abs(candle.high - previous), Math.abs(candle.low - previous));
    if (i < length) {
      sum += range;
      if (i === length - 1) atr = sum / length;
    } else if (atr !== undefined) {
      atr = (atr * (length - 1) + range) / length;
    }
    return atr === undefined ? {} : { atr };
  });
}

// RSI with Wilder's smoothing, as TradingView draws it, and the moving average of the RSI beside it.
export function relativeStrength(candles: readonly Candle[], length: number, smoothing: number): { rsi?: number; rsiMa?: number }[] {
  let gain = 0;
  let loss = 0;
  const rsi: (number | undefined)[] = candles.map((candle, i) => {
    if (i === 0) return undefined;
    const change = candle.close - candles[i - 1]!.close;
    const up = Math.max(change, 0);
    const down = Math.max(-change, 0);
    if (i <= length) {
      gain += up / length;
      loss += down / length;
      if (i < length) return undefined;
    } else {
      gain = (gain * (length - 1) + up) / length;
      loss = (loss * (length - 1) + down) / length;
    }
    return loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
  });
  return rsi.map((value, i) => {
    const window = rsi.slice(Math.max(0, i - smoothing + 1), i + 1);
    const full = window.length === smoothing && window.every((v) => v !== undefined);
    return { rsi: value, rsiMa: full ? window.reduce((sum: number, v) => sum + v!, 0) / smoothing : undefined };
  });
}


// Average daily range in %: the mean, over the last days, of each day's high against its low. On an intraday chart the
// bars are gathered into the desk's days first, the current day counting with its range so far.
export function averageDailyRange(candles: readonly Candle[], length: number): { adr?: number }[] {
  const days: { key: string; high: number; low: number }[] = [];
  return candles.map((candle) => {
    const key = deskDay(candle.timestamp);
    const today = days.at(-1);
    if (today?.key === key) {
      today.high = Math.max(today.high, candle.high);
      today.low = Math.min(today.low, candle.low);
    } else {
      days.push({ key, high: candle.high, low: candle.low });
    }
    if (days.length < length) return {};
    const recent = days.slice(-length);
    return { adr: (recent.reduce((sum, day) => sum + day.high / day.low, 0) / length - 1) * 100 };
  });
}

export const OPEN_PERIODS = ['day', 'week', 'month', 'year'] as const;
export type OpenPeriod = (typeof OPEN_PERIODS)[number];

// The desk's day, Monday-started week, month and year a bar belongs to.
function periodKeys(timestamp: number): Record<OpenPeriod, string> {
  const day = deskDay(timestamp);
  return { day, week: mondayOfDay(day), month: day.slice(0, 7), year: day.slice(0, 4) };
}

// The open of the period before: PDO, PWO, PMO, PYO.
export type PreviousOpen = `p${OpenPeriod}`;
export const previousOf = (period: OpenPeriod): PreviousOpen => `p${period}`;
export type PeriodOpens = Partial<Record<OpenPeriod | PreviousOpen, number>>;

// Each bar carries the open of its day, week, month and year (DO, WO, MO, YO), and the open of the day, week, month
// and year before (PDO, PWO, PMO, PYO). The first bar may stand anywhere in its week, month or year: the opens it has
// missed are read from the daily bars, and left out without them (22 Dec. 2026: a year's open was the first bar's).
// `fromListing`: the first daily bar is known to be the stock's first ever, and so opens its year, month and week.
export function periodOpens(candles: readonly (Candle & { open: number })[], daily: readonly (Candle & { open: number })[] = [], fromListing = false): PeriodOpens[] {
  const current: Partial<Record<OpenPeriod, { key: string; open: number | undefined }>> = {};
  const previous: Partial<Record<OpenPeriod, number>> = {};
  if (candles[0]) {
    const days = daily.map((d) => periodKeys(d.timestamp));
    // The first day of a period, known as such by the day before it, or by the stock's listing.
    const firstDay = (period: OpenPeriod, key: string | undefined) => {
      const i = days.findIndex((d) => d[period] === key);
      return i > 0 || (i === 0 && fromListing) ? i : undefined;
    };
    const keys = periodKeys(candles[0].timestamp);
    for (const period of OPEN_PERIODS) {
      const first = firstDay(period, keys[period]);
      current[period] = { key: keys[period], open: first === undefined ? undefined : daily[first]!.open };
      const before = first ? firstDay(period, days[first - 1]![period]) : undefined;
      if (before !== undefined) previous[period] = daily[before]!.open;
    }
  }
  return candles.map((candle) => {
    const keys = periodKeys(candle.timestamp);
    const opens = {} as PeriodOpens;
    for (const period of OPEN_PERIODS) {
      if (current[period]?.key !== keys[period]) {
        previous[period] = current[period]!.open;
        current[period] = { key: keys[period], open: candle.open };
      }
      opens[period] = current[period]!.open;
      if (previous[period] !== undefined) opens[previousOf(period)] = previous[period];
    }
    return opens;
  });
}

// Where an open's line starts, `last` being the last bar: the first bar of its period for a current open; for the open
// before, the first bar of the period before, where that open happened. The line runs from the candle it came from,
// rather than floating in the margin on a period's first day (1 Dec. 2026).
export function openLineStart(result: readonly PeriodOpens[], key: OpenPeriod | PreviousOpen, last: number): number {
  const changes = (i: number) => i === 0 || result[i]?.[key] !== result[i - 1]?.[key];
  let start = last;
  while (start > 0 && !changes(start)) start--;
  const base = OPEN_PERIODS.find((period) => previousOf(period) === key);
  if (!base || start === 0) return start;
  const before = result[start]?.[key];
  let from = start - 1;
  while (from > 0 && result[from - 1]?.[base] === before) from--;
  return from;
}

// TradingView's ADR on an intraday chart: computed on the daily bars, each intraday bar taking the value of its day.
export function adrFromDaily(candles: readonly Candle[], daily: readonly Candle[], length: number): { adr?: number }[] {
  const series = averageDailyRange(daily, length);
  const days = daily.map((d, i) => ({ key: deskDay(d.timestamp), adr: series[i]?.adr }));
  let day = -1;
  return candles.map((candle) => {
    const key = deskDay(candle.timestamp);
    while (day + 1 < days.length && days[day + 1]!.key <= key) day++;
    const adr = days[day]?.adr;
    return adr === undefined ? {} : { adr };
  });
}

type VolumeProfile = {
  low: number;
  step: number;
  up: number[];
  down: number[];
  // The row that traded the most: the point of control.
  poc: number;
  // First and last rows of the value area, around the POC.
  valueArea: readonly [number, number];
};

// Each bar's volume spread over the price rows its range covers, in proportion; buying when it closes at or above its
// open. The value area grows from the POC towards the heavier neighbour until it holds the share asked of the volume.
export function volumeProfile(candles: readonly (Candle & { open: number })[], rows: number, valueAreaShare: number): VolumeProfile | null {
  const traded = candles.filter((c) => (c.volume ?? 0) > 0);
  if (traded.length === 0 || rows < 1) return null;
  const low = Math.min(...traded.map((c) => c.low));
  const high = Math.max(...traded.map((c) => c.high));
  const step = (high - low) / rows || 1;
  const up = new Array<number>(rows).fill(0);
  const down = new Array<number>(rows).fill(0);
  const rowOf = (price: number) => Math.min(rows - 1, Math.floor((price - low) / step));
  for (const c of traded) {
    const side = c.close >= c.open ? up : down;
    const range = c.high - c.low;
    for (let r = rowOf(c.low); r <= rowOf(c.high); r++) {
      const share = range === 0 ? 1 : (Math.min(c.high, low + (r + 1) * step) - Math.max(c.low, low + r * step)) / range;
      side[r]! += c.volume! * share;
    }
  }
  const total = up.map((u, r) => u + down[r]!);
  const poc = total.indexOf(Math.max(...total));
  const wanted = total.reduce((sum, v) => sum + v, 0) * valueAreaShare;
  let [from, to] = [poc, poc];
  let held = total[poc]!;
  while (held < wanted && (from > 0 || to < rows - 1)) {
    const below = from > 0 ? total[from - 1]! : -1;
    const above = to < rows - 1 ? total[to + 1]! : -1;
    if (above >= below) held += total[++to]!;
    else held += total[--from]!;
  }
  return { low, step, up, down, poc, valueArea: [from, to] };
}

// Williams fractals: a high above the `span` highs on each side of it, a low below the `span` lows on each side. Known
// only once `span` bars have closed after it, as on TradingView.
export function williamsFractals(candles: readonly Candle[], span: number): { high?: number; low?: number }[] {
  return candles.map((bar, i) => {
    if (i < span || i + span >= candles.length) return {};
    const around = [...candles.slice(i - span, i), ...candles.slice(i + 1, i + span + 1)];
    return {
      ...(around.every((other) => other.high < bar.high) ? { high: bar.high } : {}),
      ...(around.every((other) => other.low > bar.low) ? { low: bar.low } : {}),
    };
  });
}

// Bollinger bands as TradingView computes them: the simple average of the closes, and the population standard
// deviation around it.
export function bollingerBands(candles: readonly Candle[], length: number, deviations: number): { up?: number; mid?: number; dn?: number }[] {
  return candles.map((_, i) => {
    if (i + 1 < length) return {};
    const closes = candles.slice(i + 1 - length, i + 1).map((c) => c.close);
    const mid = closes.reduce((sum, close) => sum + close, 0) / length;
    const spread = deviations * Math.sqrt(closes.reduce((sum, close) => sum + (close - mid) ** 2, 0) / length);
    return { up: mid + spread, mid, dn: mid - spread };
  });
}

// An exponential average as TradingView's ta.ema: seeded with the simple average of its first values, then 2/(n+1)
// of each new one. Undefined until it has them, and where its source is.
export function exponentialAverage(values: readonly (number | undefined)[], length: number): (number | undefined)[] {
  let average: number | undefined;
  let sum = 0;
  let count = 0;
  return values.map((value) => {
    if (value === undefined) return undefined;
    if (average !== undefined) {
      average = (2 * value + (length - 1) * average) / (length + 1);
      return average;
    }
    sum += value;
    count += 1;
    if (count === length) average = sum / length;
    return average;
  });
}

// The Money Flow Index: a volume-weighted RSI. Each bar's typical price (high, low and close averaged) times its
// volume flows in when the typical price rose from the bar before, out when it fell; over `length` bars, the inflow
// over the outflow, scaled from 0 to 100. Undefined until `length` bars have followed a first one.
export function moneyFlowIndex(candles: readonly Candle[], length: number): { mfi?: number }[] {
  const typical = candles.map((c) => (c.high + c.low + c.close) / 3);
  const flows = candles.map((c, i) => (i === 0 ? 0 : Math.sign(typical[i]! - typical[i - 1]!) * typical[i]! * (c.volume ?? 0)));
  let inflow = 0;
  let outflow = 0;
  return candles.map((_, i) => {
    const flow = flows[i]!;
    if (flow > 0) inflow += flow;
    else outflow -= flow;
    if (i > length) {
      const gone = flows[i - length]!;
      if (gone > 0) inflow -= gone;
      else outflow += gone;
    }
    if (i < length) return {};
    return { mfi: outflow === 0 ? 100 : 100 - 100 / (1 + inflow / outflow) };
  });
}

// Tom Joseph's Elliott Wave Oscillator: the fast moving average of the close less the slow one (5 and 35), a
// histogram. Its highest bar marks the third wave; a fifth wave that pushes price to a new high on a lower bar is the
// divergence that ends an impulse. Undefined until the slow average has its bars.
// With a `window` and a `bandPct`, its bands as Tom Joseph drew them: a share (60 %) of the oscillator's highest
// value over the last `window` bars above, of its lowest below. A bar beyond the upper band is third-wave strength; a
// pullback that stays short of the lower band and heads to zero a fourth; a new price high on a bar under the band the
// fifth's divergence.
export function elliottWaveOscillator(candles: readonly Candle[], fast: number, slow: number, window = 0, bandPct = 0): { ewo?: number; upper?: number; lower?: number }[] {
  const average = (length: number): (number | null)[] => {
    let sum = 0;
    return candles.map((candle, i) => {
      sum += candle.close - (i >= length ? candles[i - length]!.close : 0);
      return i >= length - 1 ? sum / length : null;
    });
  };
  const [quick, slack] = [average(fast), average(slow)];
  const ewo = candles.map((_, i) => (quick[i] !== null && slack[i] !== null ? quick[i]! - slack[i]! : undefined));
  return ewo.map((value, i) => {
    if (value === undefined) return {};
    if (window <= 0 || bandPct <= 0) return { ewo: value };
    const seen = ewo.slice(Math.max(0, i - window + 1), i + 1).filter((v): v is number => v !== undefined);
    const highest = Math.max(0, ...seen);
    const lowest = Math.min(0, ...seen);
    return { ewo: value, ...(highest > 0 ? { upper: (highest * bandPct) / 100 } : {}), ...(lowest < 0 ? { lower: (lowest * bandPct) / 100 } : {}) };
  });
}

// Donchian's channel: the highest high and the lowest low of the last `length` bars, this one included, and their
// middle. The breakout levels of a range, and the trailing exit of a trend follower.
export function donchianChannel(candles: readonly Candle[], length: number): { upper?: number; middle?: number; lower?: number }[] {
  return candles.map((_, i) => {
    if (i + 1 < length) return {};
    const seen = candles.slice(i + 1 - length, i + 1);
    const upper = Math.max(...seen.map((c) => c.high));
    const lower = Math.min(...seen.map((c) => c.low));
    return { upper, middle: (upper + lower) / 2, lower };
  });
}

// Where the close stands under the highest high of the last `length` bars (252: a year of sessions), in percent:
// 0 at a new high, −12 twelve percent under it.
export function distanceFromHigh(candles: readonly Candle[], length: number): { dist?: number }[] {
  return candles.map((candle, i) => {
    const seen = candles.slice(Math.max(0, i + 1 - length), i + 1);
    const highest = Math.max(...seen.map((c) => c.high));
    return highest > 0 ? { dist: (candle.close / highest - 1) * 100 } : {};
  });
}

// Chaikin's money flow: each bar's close placed in its range (+1 at the high, −1 at the low) times its volume, summed
// over `length` bars and divided by the volume of those bars: between −1 and 1, buyers' money above zero.
export function chaikinMoneyFlow(candles: readonly Candle[], length: number): { cmf?: number }[] {
  const flow = candles.map((c) => (c.high === c.low ? 0 : (((c.close - c.low) - (c.high - c.close)) / (c.high - c.low)) * (c.volume ?? 0)));
  return candles.map((_, i) => {
    if (i + 1 < length) return {};
    const volume = candles.slice(i + 1 - length, i + 1).reduce((sum, c) => sum + (c.volume ?? 0), 0);
    return volume > 0 ? { cmf: flow.slice(i + 1 - length, i + 1).reduce((sum, f) => sum + f, 0) / volume } : {};
  });
}

// MACD as TradingView computes it: the fast exponential average less the slow, its signal line, and the histogram,
// MACD less signal (klinecharts doubles it, as Chinese platforms do). Keyed as klinecharts' own: dif, dea, macd.
export function movingAverageConvergence(candles: readonly Candle[], fast: number, slow: number, signal: number): { dif?: number; dea?: number; macd?: number }[] {
  const closes = candles.map((candle) => candle.close);
  const fastAverage = exponentialAverage(closes, fast);
  const slowAverage = exponentialAverage(closes, slow);
  const dif = closes.map((_, i) => (fastAverage[i] !== undefined && slowAverage[i] !== undefined ? fastAverage[i] - slowAverage[i] : undefined));
  const dea = exponentialAverage(dif, signal);
  return dif.map((line, i) => {
    if (line === undefined) return {};
    const signalLine = dea[i];
    return signalLine === undefined ? { dif: line } : { dif: line, dea: signalLine, macd: line - signalLine };
  });
}

// Parabolic SAR as TradingView computes it (ta.sar): the trend read from the first two closes, the stop moved toward
// the extreme point by a factor that grows by `increment` at each new extreme up to `maximum`, never inside the two
// bars before; a bar crossing it turns the trend, the stop jumping to the extreme of the trend that ended.
export function parabolicSar(candles: readonly Candle[], start: number, increment: number, maximum: number): { sar?: number }[] {
  let sar = 0;
  let extreme = 0;
  let factor = start;
  let rising = false;
  return candles.map((candle, i) => {
    if (i === 0) return {};
    const before = candles[i - 1]!;
    let turned = i === 1;
    if (turned) {
      rising = candle.close > before.close;
      extreme = rising ? candle.high : candle.low;
      sar = rising ? before.low : before.high;
    }
    sar += factor * (extreme - sar);
    if (rising ? sar > candle.low : sar < candle.high) {
      turned = true;
      sar = rising ? Math.max(candle.high, extreme) : Math.min(candle.low, extreme);
      rising = !rising;
      extreme = rising ? candle.high : candle.low;
      factor = start;
    }
    if (!turned && (rising ? candle.high > extreme : candle.low < extreme)) {
      extreme = rising ? candle.high : candle.low;
      factor = Math.min(factor + increment, maximum);
    }
    const earlier = candles[i - 2];
    sar = rising ? Math.min(sar, before.low, earlier?.low ?? before.low) : Math.max(sar, before.high, earlier?.high ?? before.high);
    return { sar };
  });
}

// Volume-weighted average price from the bar at `anchor` on: what those who bought since an event (results, a gap, a
// high, a low) paid on average, with the standard deviation of the price around it over the same bars, weighted the
// same way (the bands at one and two sigmas). Nothing before the anchor.
export function anchoredVwap(candles: readonly Candle[], anchor: number): ({ vwap: number; sigma: number } | null)[] {
  let priceVolume = 0;
  let squaredVolume = 0;
  let volume = 0;
  return candles.map((candle, i) => {
    if (i < anchor) return null;
    const typical = (candle.high + candle.low + candle.close) / 3;
    const weight = candle.volume ?? 0;
    priceVolume += typical * weight;
    squaredVolume += typical * typical * weight;
    volume += weight;
    if (!(volume > 0)) return { vwap: typical, sigma: 0 };
    const vwap = priceVolume / volume;
    return { vwap, sigma: Math.sqrt(Math.max(0, squaredVolume / volume - vwap * vwap)) };
  });
}

// A bar's volume against the usual one. Bars of a day or longer: the average of the `length` bars before. Within the
// day: the average at the same time of day over the `length` sessions before, the open's rush against the open's, from
// one session on (an intraday chart holds few).
// ponytail: the desk's time of day; the weeks the US and Europe change clocks apart, a US stock's bars meet the hour before's.
export function relativeVolume(candles: readonly Candle[], length: number, intraday: boolean): { rvol?: number }[] {
  const before = new Map<string, number[]>();
  return candles.map((candle) => {
    const volume = candle.volume ?? 0;
    const { hour, minute } = intraday ? zonedParts(candle.timestamp) : { hour: 0, minute: 0 };
    const key = `${hour}:${minute}`;
    const usual = before.get(key) ?? [];
    const enough = usual.length >= (intraday ? 1 : length);
    const average = enough ? usual.reduce((sum, v) => sum + v, 0) / usual.length : 0;
    usual.push(volume);
    if (usual.length > length) usual.shift();
    before.set(key, usual);
    return average > 0 ? { rvol: volume / average } : {};
  });
}

// The stock's close over its benchmark's (an index, a sector) at the same time, the benchmark's last close at or before:
// rising, the stock does better than it. With its moving average over `length` bars.
export function comparativeStrength(candles: readonly Candle[], benchmark: readonly Candle[], length: number): { rs?: number; rsMa?: number }[] {
  let j = -1;
  const ratios = candles.map((candle) => {
    while (j + 1 < benchmark.length && benchmark[j + 1]!.timestamp <= candle.timestamp) j++;
    const reference = benchmark[j];
    return reference && reference.close > 0 ? candle.close / reference.close : null;
  });
  return ratios.map((rs, i) => {
    if (rs === null) return {};
    const window = ratios.slice(i + 1 - length, i + 1);
    const full = i + 1 >= length && window.every((v) => v !== null);
    return full ? { rs, rsMa: window.reduce<number>((sum, v) => sum + v!, 0) / length } : { rs };
  });
}

// Stop lines at a distance from each bar, by a measure of its volatility (an ATR, or an ADR in price): a long's stop
// that distance times `multiple` under the bar's low, a short's over its high. Undefined where the measure is.
export function volatilityStops(candles: readonly Candle[], distance: readonly (number | undefined)[], multiple: number): { long?: number; short?: number }[] {
  return candles.map((candle, i) => {
    const d = distance[i];
    return d === undefined || !Number.isFinite(d) ? {} : { long: candle.low - multiple * d, short: candle.high + multiple * d };
  });
}

// The ADR in price: its percent of each bar's close.
export const adrDistance = (candles: readonly Candle[], adr: readonly { adr?: number }[]) => adr.map((row, i) => (row.adr === undefined ? undefined : (row.adr / 100) * candles[i]!.close));
