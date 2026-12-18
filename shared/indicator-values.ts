import {
  averageDailyRange,
  averageTrueRange,
  bollingerBands,
  comparativeStrength,
  movingAverageConvergence,
  OPEN_PERIODS,
  parabolicSar,
  periodOpens,
  relativeStrength,
  relativeVolume,
  sessionVwap,
  volumeProfile,
  williamsFractals,
  elliottWaveOscillator,
  exponentialAverage,
  moneyFlowIndex, donchianChannel, distanceFromHigh, chaikinMoneyFlow,
  volatilityStops,
  adrDistance,
  previousOf,
} from './indicator-math.ts';
import { t } from './i18n.ts';
import { DAY_MS } from './time.ts';
import { classifyVolume } from './volume-classes.ts';

// Every indicator of the chart computed by name, as the page draws it (its own functions, or klinecharts' formulas
// checked against TradingView's), for what reads the desk without a chart: Hermes' chart analyses. Each line's values
// follow the candles, null before the indicator has enough of them. The defaults are the catalog's
// (web/src/chart/indicator-catalog.ts).
export type Candle = { timestamp: number; open: number; high: number; low: number; close: number; volume: number };
export type IndicatorValues = { lines: Record<string, (number | string | null)[]>; summary?: Record<string, number> };

const sma = (values: readonly (number | null)[], length: number): (number | null)[] =>
  values.map((_, i) => {
    if (i + 1 < length) return null;
    const window = values.slice(i + 1 - length, i + 1);
    return window.every((v) => v !== null) ? window.reduce<number>((sum, v) => sum + v!, 0) / length : null;
  });
const ema = (values: readonly number[], length: number): (number | null)[] => exponentialAverage(values, length).map((v) => v ?? null);
const rounded = (value: number | null | undefined): number | null => (value === null || value === undefined || !Number.isFinite(value) ? null : Number(value.toPrecision(8)));
const column = <T>(rows: readonly T[], pick: (row: T) => number | null | undefined) => rows.map((row) => rounded(pick(row)));
const extreme = (candles: readonly Candle[], i: number, length: number) => {
  const window = candles.slice(i + 1 - length, i + 1);
  return { high: Math.max(...window.map((c) => c.high)), low: Math.min(...window.map((c) => c.low)) };
};

function kdj(candles: readonly Candle[], length: number, kSmoothing: number, dSmoothing: number) {
  let k = 50;
  let d = 50;
  return candles.map((candle, i) => {
    if (i + 1 < length) return { k: null, d: null, j: null };
    const { high, low } = extreme(candles, i, length);
    const rsv = ((candle.close - low) / (high - low || 1)) * 100;
    k = ((kSmoothing - 1) * k + rsv) / kSmoothing;
    d = ((dSmoothing - 1) * d + k) / dSmoothing;
    return { k, d, j: 3 * k - 2 * d };
  });
}

function cci(candles: readonly Candle[], length: number) {
  const typical = candles.map((c) => (c.high + c.low + c.close) / 3);
  return typical.map((tp, i) => {
    if (i + 1 < length) return null;
    const window = typical.slice(i + 1 - length, i + 1);
    const mean = window.reduce((sum, v) => sum + v, 0) / length;
    const deviation = window.reduce((sum, v) => sum + Math.abs(v - mean), 0) / length;
    return deviation === 0 ? 0 : (tp - mean) / deviation / 0.015;
  });
}

const williams = (candles: readonly Candle[], length: number) =>
  candles.map((candle, i) => {
    if (i + 1 < length) return null;
    const { high, low } = extreme(candles, i, length);
    return high === low ? 0 : ((candle.close - high) / (high - low)) * 100;
  });

// Wilder's directional movement: +DI, −DI, the ADX smoothed over the same period, the ADXR its average with the ADX
// `adxrLength` bars before.
function dmi(candles: readonly Candle[], length: number, adxrLength: number) {
  let tr = 0;
  let plus = 0;
  let minus = 0;
  let dxSum = 0;
  let adx: number | null = null;
  const out: { pdi: number | null; mdi: number | null; adx: number | null; adxr: number | null }[] = [];
  candles.forEach((candle, i) => {
    const before = candles[i - 1] ?? candle;
    const range = Math.max(candle.high - candle.low, Math.abs(candle.high - before.close), Math.abs(before.close - candle.low));
    const upMove = candle.high - before.high;
    const downMove = before.low - candle.low;
    const up = upMove > 0 && upMove > downMove ? upMove : 0;
    const down = downMove > 0 && downMove > upMove ? downMove : 0;
    if (i < length) {
      tr += range;
      plus += up;
      minus += down;
    } else {
      tr = tr - tr / length + range;
      plus = plus - plus / length + up;
      minus = minus - minus / length + down;
    }
    if (i + 1 < length) return out.push({ pdi: null, mdi: null, adx: null, adxr: null });
    const pdi = tr === 0 ? 0 : (plus * 100) / tr;
    const mdi = tr === 0 ? 0 : (minus * 100) / tr;
    const dx = pdi + mdi === 0 ? 0 : (Math.abs(pdi - mdi) / (pdi + mdi)) * 100;
    if (i + 1 < 2 * length - 1) dxSum += dx;
    else if (adx === null) adx = (dxSum + dx) / length;
    else adx = (adx * (length - 1) + dx) / length;
    const earlier = out[i - (adxrLength - 1)]?.adx ?? null;
    out.push({ pdi, mdi, adx, adxr: adx !== null && earlier !== null ? (earlier + adx) / 2 : null });
  });
  return out;
}

function onBalance(candles: readonly Candle[]) {
  let total = 0;
  return candles.map((candle, i) => {
    const before = candles[i - 1];
    if (before && candle.close > before.close) total += candle.volume;
    if (before && candle.close < before.close) total -= candle.volume;
    return total;
  });
}

// The benchmark of a comparative strength none was picked for: the S&P 500's ETF.
export const DEFAULT_BENCHMARK = 'SPY';
// What an indicator reads besides the stock's candles: the benchmark's, for the comparative strength.
export type IndicatorContext = { benchmark?: readonly Candle[] };
type Compute = (candles: readonly Candle[], params: readonly number[], context: IndicatorContext) => IndicatorValues;
// Bars within the day: two of them closer than a day.
const isIntraday = (candles: readonly Candle[]) => candles.some((c, i) => i > 0 && c.timestamp - candles[i - 1]!.timestamp < DAY_MS);
const each = (periods: readonly number[], label: (p: number) => string, line: (p: number) => (number | null)[]) =>
  Object.fromEntries(periods.map((p) => [label(p), line(p).map(rounded)]));

const INDICATORS: Record<string, { defaults: readonly number[]; compute: Compute }> = {
  MA: { defaults: [20, 50], compute: (c, p) => ({ lines: each(p, (n) => t('MM {n}', { n }), (n) => sma(c.map((x) => x.close), n)) }) },
  EMA: { defaults: [9, 21], compute: (c, p) => ({ lines: each(p, (n) => t('MME {n}', { n }), (n) => ema(c.map((x) => x.close), n)) }) },
  VWAP: { defaults: [], compute: (c) => ({ lines: { VWAP: column(sessionVwap(c), (r) => r.vwap) } }) },
  DWMYO: {
    defaults: [],
    compute: (c) => {
      const opens = periodOpens(c);
      const names = { day: t('Ouverture du jour'), week: t('Ouverture de la semaine'), month: t('Ouverture du mois'), year: t("Ouverture de l'année") };
      const before = { day: t('Ouverture du jour précédent'), week: t('Ouverture de la semaine précédente'), month: t('Ouverture du mois précédent'), year: t("Ouverture de l'année précédente") };
      return {
        lines: Object.fromEntries([
          ...OPEN_PERIODS.map((period) => [names[period], column(opens, (o) => o[period])]),
          ...OPEN_PERIODS.map((period) => [before[period], column(opens, (o) => o[previousOf(period)])]),
        ]),
      };
    },
  },
  FRACTALS: {
    defaults: [2],
    compute: (c, [span]) => {
      const fractals = williamsFractals(c, span!);
      return { lines: { 'Fractale haute': column(fractals, (f) => f.high), 'Fractale basse': column(fractals, (f) => f.low) } };
    },
  },
  SAR: { defaults: [2, 2, 20], compute: (c, [start, step, max]) => ({ lines: { SAR: column(parabolicSar(c, start! / 100, step! / 100, max! / 100), (s) => s.sar) } }) },
  BOLL: {
    defaults: [20, 2],
    compute: (c, [length, deviations]) => {
      const bands = bollingerBands(c, length!, deviations!);
      return { lines: { [t('Haute')]: column(bands, (b) => b.up), [t('Médiane')]: column(bands, (b) => b.mid), [t('Basse')]: column(bands, (b) => b.dn) } };
    },
  },
  ADR: { defaults: [20], compute: (c, [length]) => ({ lines: { 'ADR %': column(averageDailyRange(c, length!), (r) => r.adr) } }) },
  ATR: { defaults: [14], compute: (c, [length]) => ({ lines: { ATR: column(averageTrueRange(c, length!), (r) => r.atr) } }) },
  RSI: {
    defaults: [14, 14],
    compute: (c, [length, smoothing]) => {
      const rsi = relativeStrength(c, length!, smoothing!);
      return { lines: { RSI: column(rsi, (r) => r.rsi), [t('Moyenne')]: column(rsi, (r) => r.rsiMa) } };
    },
  },
  MACD: {
    defaults: [12, 26, 9],
    compute: (c, [fast, slow, signal]) => {
      const macd = movingAverageConvergence(c, fast!, slow!, signal!);
      return { lines: { MACD: column(macd, (m) => m.dif), [t('Signal')]: column(macd, (m) => m.dea), [t('Histogramme')]: column(macd, (m) => m.macd) } };
    },
  },
  KDJ: {
    defaults: [9, 3, 3],
    compute: (c, [length, k, d]) => {
      const values = kdj(c, length!, k!, d!);
      return { lines: { K: column(values, (v) => v.k), D: column(values, (v) => v.d), J: column(values, (v) => v.j) } };
    },
  },
  CCI: { defaults: [20], compute: (c, [length]) => ({ lines: { CCI: cci(c, length!).map(rounded) } }) },
  WR: { defaults: [14], compute: (c, p) => ({ lines: each(p, (n) => `%R ${n}`, (n) => williams(c, n)) }) },
  ROC: {
    defaults: [12, 6],
    compute: (c, [length, smoothing]) => {
      const roc = c.map((candle, i) => (i < length! ? null : ((candle.close - c[i - length!]!.close) / c[i - length!]!.close) * 100));
      return { lines: { ROC: roc.map(rounded), [t('Moyenne')]: sma(roc, smoothing!).map(rounded) } };
    },
  },
  EWO: {
    defaults: [5, 35, 100, 60],
    compute: (c, [fast, slow, window, pct]) => {
      const rows = elliottWaveOscillator(c, fast!, slow!, window!, pct!);
      return { lines: { EWO: column(rows, (r) => r.ewo), [t('Bande haute')]: column(rows, (r) => r.upper), [t('Bande basse')]: column(rows, (r) => r.lower) } };
    },
  },
  DONCH: {
    defaults: [20],
    compute: (c, [length]) => {
      const rows = donchianChannel(c, length!);
      return { lines: { [t('Haute')]: column(rows, (r) => r.upper), [t('Médiane')]: column(rows, (r) => r.middle), [t('Basse')]: column(rows, (r) => r.lower) } };
    },
  },
  DISTHIGH: { defaults: [252], compute: (c, [length]) => ({ lines: { '%': column(distanceFromHigh(c, length!), (r) => r.dist) } }) },
  CMF: { defaults: [20], compute: (c, [length]) => ({ lines: { CMF: column(chaikinMoneyFlow(c, length!), (r) => r.cmf) } }) },
  // The measure: 0 the ATR, 1 the ADR.
  VOLSTOP: {
    defaults: [1, 20, 1.5],
    compute: (c, [measure, length, multiple]) => {
      const distance = measure === 0 ? averageTrueRange(c, length!).map((r) => r.atr) : adrDistance(c, averageDailyRange(c, length!));
      const rows = volatilityStops(c, distance, multiple!);
      return { lines: { [t('Stop long')]: column(rows, (r) => r.long), [t('Stop court')]: column(rows, (r) => r.short) } };
    },
  },
  MFI: { defaults: [14], compute: (c, [length]) => ({ lines: { MFI: column(moneyFlowIndex(c, length!), (r) => r.mfi) } }) },
  AO: {
    defaults: [5, 34],
    compute: (c, [fast, slow]) => {
      const median = c.map((x) => (x.high + x.low) / 2);
      const [f, s] = [sma(median, fast!), sma(median, slow!)];
      return { lines: { AO: f.map((v, i) => rounded(v !== null && s[i] !== null ? v - s[i]! : null)) } };
    },
  },
  DMI: {
    defaults: [14, 6],
    compute: (c, [length, adxr]) => {
      const values = dmi(c, length!, adxr!);
      return { lines: { '+DI': column(values, (v) => v.pdi), '−DI': column(values, (v) => v.mdi), ADX: column(values, (v) => v.adx), ADXR: column(values, (v) => v.adxr) } };
    },
  },
  VOL: {
    defaults: [20],
    compute: (c, p) => ({ lines: { [t('Volume')]: c.map((x) => x.volume), ...each(p, (n) => t('Moyenne {n}', { n }), (n) => sma(c.map((x) => x.volume), n)) } }),
  },
  RVOL: {
    defaults: [20],
    compute: (c, [length]) => ({ lines: { [t('Volume relatif')]: column(relativeVolume(c, length!, isIntraday(c)), (r) => r.rvol) } }),
  },
  // Against its benchmark's candles (SPY unless the choice names another); none without them.
  RS: {
    defaults: [50],
    compute: (c, [length], { benchmark }): IndicatorValues => {
      if (!benchmark) return { lines: {} };
      const values = comparativeStrength(c, benchmark, length!);
      return { lines: { [t('Force relative')]: column(values, (v) => v.rs), [t('Moyenne')]: column(values, (v) => v.rsMa) } };
    },
  },
  OBV: {
    defaults: [30],
    compute: (c, [length]) => {
      const obv = onBalance(c);
      return { lines: { OBV: obv, [t('Moyenne')]: sma(obv, length!).map(rounded) } };
    },
  },
  VOLB: {
    defaults: [20, 30, 0, 3, 0.25],
    compute: (c, [maLength, lookback, minVolume, highRelative, lowRelative]) => {
      const bars = classifyVolume(c, { maLength: maLength!, lookback: lookback!, minVolume: minVolume!, highRelative: highRelative!, lowRelative: lowRelative! });
      return { lines: { [t('Volume relatif')]: column(bars, (b) => b.relative), [t('Classe')]: bars.map((b) => b.kind) } };
    },
  },
  // Over every candle given (the page's visible range): the point of control and the value area, as prices.
  VRVP: {
    defaults: [24, 70, 30],
    compute: (c, [rows, valueArea]) => {
      const profile = volumeProfile(c, rows!, valueArea! / 100);
      if (!profile) return { lines: {} };
      const price = (row: number) => rounded(profile.low + row * profile.step)!;
      return { lines: {}, summary: { POC: price(profile.poc + 0.5), [t('Zone de valeur haute')]: price(profile.valueArea[1] + 1), [t('Zone de valeur basse')]: price(profile.valueArea[0]) } };
    },
  },
};

export const COMPUTED_INDICATORS = Object.keys(INDICATORS);
export const indicatorDefaults = (name: string) => INDICATORS[name]?.defaults ?? null;

// An indicator's values over the candles, with the params given (the defaults for those left out); null for a name the
// desk does not compute here (the fundamentals have their own reading).
export function indicatorValues(name: string, candles: readonly Candle[], params: readonly number[] = [], context: IndicatorContext = {}): IndicatorValues | null {
  const indicator = INDICATORS[name];
  if (!indicator) return null;
  const merged = indicator.defaults.map((value, i) => params[i] ?? value);
  // Lists of periods (MA, EMA, WR, VOL) take as many as given.
  const full = params.length > indicator.defaults.length && ['MA', 'EMA', 'WR', 'VOL'].includes(name) ? [...params] : merged;
  return indicator.compute(candles, full, context);
}
