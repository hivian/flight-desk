import type * as KLineCharts from 'klinecharts';
import type { IndicatorTemplate, KLineData } from 'klinecharts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Tokens } from '../tokens.ts';

// The desk's own indicators as KLineChart holds them: each template captured as it registers, its calculation run on
// bars the test writes, its drawing on a canvas that only records what is asked of it.
const registered = vi.hoisted(() => {
  (globalThis as { window?: unknown }).window ??= { navigator: { userAgent: 'node' } };
  return new Map<string, IndicatorTemplate>();
});
vi.mock('klinecharts', async (importOriginal) => {
  const real = await importOriginal<typeof KLineCharts>();
  return { ...real, registerIndicator: (template: IndicatorTemplate) => registered.set(template.name, template) };
});
const { drawLevels, registerCustomIndicators, volatilityNow } = await import('./custom-indicators.ts');
const { withAlpha } = await import('../tokens.ts');
const { averageTrueRange, averageDailyRange, adrFromDaily, adrDistance, parabolicSar, volatilityStops } = await import('../../../shared/indicator-math.ts');

const tokens = new Proxy({ font: 'B612', fontSize: 11 } as Record<string, unknown>, { get: (t, name) => t[name as string] ?? '#112233' }) as unknown as Tokens;
registerCustomIndicators(tokens);

const DAY = 86_400_000;
const START = Date.UTC(2025, 6, 1, 15);
// A bar a day from 1 July 2025, rising by one each day.
const bars = (count: number, step = DAY): KLineData[] =>
  Array.from({ length: count }, (_, i) => ({ timestamp: START + i * step, open: 100 + i, high: 102 + i, low: 98 + i, close: 101 + i, volume: 1000 }));

type Call = [string, ...unknown[]];
const canvas = () => {
  const calls: Call[] = [];
  const ctx = new Proxy({} as Record<string, unknown>, {
    get: (target, name) => (name in target ? target[name as string] : name === 'measureText' ? (text: string) => ({ width: text.length * 6 }) : (...args: unknown[]) => void calls.push([String(name), ...args])),
    set: (target, name, value) => ((target[name as string] = value), true),
  });
  return { ctx, calls, named: (name: string) => calls.filter((c) => c[0] === name) };
};
const extend = (patch: Record<string, unknown> = {}) => ({ symbol: 'AIR', period: '1D', colors: ['#aa0000', '#00aa00', '#0000aa'], hidden: '', collapsed: false, ...patch });
const indicatorOf = (name: string, patch: Record<string, unknown> = {}) => ({
  name,
  calcParams: [...(registered.get(name)!.calcParams ?? [])],
  extendData: extend(),
  styles: {},
  result: [] as unknown[],
  ...patch,
});
const calc = async (name: string, data: KLineData[], patch: Record<string, unknown> = {}) => {
  const indicator = indicatorOf(name, patch);
  indicator.result = (await registered.get(name)!.calc!(data, indicator as never)) as unknown[];
  return indicator;
};
const bounding = { width: 800, height: 400, left: 0, top: 0, right: 0, bottom: 0 };
const draw = (name: string, indicator: Record<string, unknown>, data: KLineData[]) => {
  const { ctx, calls, named } = canvas();
  const result = registered.get(name)!.draw!({
    ctx: ctx as never,
    chart: { getVisibleRange: () => ({ from: 0, to: data.length }), getBarSpace: () => ({ halfGapBar: 2 }), getDataList: () => data, getPeriod: () => ({ span: 1, type: 'day' }) } as never,
    indicator: indicator as never,
    bounding: bounding as never,
    xAxis: { convertToPixel: (i: number) => i * 10 } as never,
    yAxis: { convertToPixel: (v: number) => 400 - v } as never,
  });
  return { result, calls, named };
};

// Two quarters, 100 shares, net debt 100; the main listing closes at 80 from 1 July and 120 from 12 July.
const fundamentals = (chartPriced: boolean) => ({
  currency: 'EUR',
  chartPriced,
  quarters: [
    { period: '2025-06-30', epsTtm: 4, pe: 25, fcfYieldPct: 2, evEbitda: 10, revenueGrowthPct: 8, operatingMarginPct: 12, fcfTtm: 200, ebitdaTtm: 1000, shares: 100, netDebt: 100 },
    { period: '2025-07-10', epsTtm: 5, pe: 20, fcfYieldPct: 4, evEbitda: 12, revenueGrowthPct: -3, operatingMarginPct: 10, fcfTtm: 480, ebitdaTtm: 1000, shares: 100, netDebt: 100 },
  ],
  closes: [
    { time: Date.parse('2025-07-01T16:00:00Z'), close: 80 },
    { time: Date.parse('2025-07-12T16:00:00Z'), close: 120 },
  ],
});

describe('custom indicators', () => {
  beforeEach(() => vi.stubGlobal('window', { navigator: { userAgent: 'node' }, dispatchEvent: () => true }));
  afterEach(() => vi.unstubAllGlobals());

  it('registers each one the catalog offers, and the band of the HLC area', () => {
    expect([...registered.keys()].sort()).toEqual(['ADR', 'AO', 'ATR', 'BOLL', 'CMF', 'DISTHIGH', 'DONCH', 'DWMYO', 'EVEBITDA', 'EWO', 'FCFM', 'FCFY', 'FNG', 'FRACTALS', 'GM', 'HLC_BAND', 'MACD', 'MFI', 'OPM', 'PE', 'PS', 'R40', 'REVG', 'REVQ', 'REVQQ', 'RS', 'RSI', 'RVOL', 'SAR', 'SHARES', 'VOLSTOP', 'VRVP', 'VWAP']);
  });

  it('reads the comparative strength against the benchmark the trader picked, the relative volume of each bar', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify(bars(30).map(({ timestamp, ...b }) => ({ time: timestamp, ...b, close: 200 })))));
    vi.stubGlobal('fetch', fetch);
    const rs = await calc('RS', bars(30), { extendData: extend({ benchmark: 'SMH' }) });
    expect(String((fetch.mock.calls as unknown[][])[0]![0])).toContain('symbol=SMH&period=1D');
    expect((rs.result.at(-1) as { rs: number }).rs).toBeCloseTo((101 + 29) / 200);
    vi.unstubAllGlobals();
    const rvol = await calc('RVOL', bars(30));
    // The same volume every day: as usual.
    expect((rvol.result.at(-1) as { rvol: number }).rvol).toBe(1);
  });

  it('draws the crypto Fear & Greed Index of the engine at each bar’s close', async () => {
    const shown = bars(3);
    const points = [{ time: shown[0]!.timestamp, value: 30 }, { time: shown[2]!.timestamp, value: 12 }];
    const fetch = vi.fn(async () => new Response(JSON.stringify(points)));
    vi.stubGlobal('fetch', fetch);
    const fng = await calc('FNG', shown);
    expect(String((fetch.mock.calls as unknown[][])[0]![0])).toContain('/api/fear-greed');
    expect(fng.result).toEqual([{ fng: 30 }, { fng: 30 }, { fng: 12 }]);
    vi.unstubAllGlobals();
  });

  it('computes VWAP, ATR, RSI, the bands, the fractals and the opens, one value a bar', async () => {
    const data = bars(40);
    for (const name of ['VWAP', 'ATR', 'RSI', 'BOLL', 'FRACTALS', 'DWMYO', 'VRVP']) expect((await calc(name, data)).result).toHaveLength(40);
    expect(((await calc('ATR', data)).result.at(-1) as { atr: number }).atr).toBeCloseTo(4);
  });

  it('takes the daily range on daily bars, the daily bars once per stock under a day, and the bars themselves when those fail', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify(bars(30).map(({ timestamp, ...b }) => ({ time: timestamp, ...b })))));
    vi.stubGlobal('fetch', fetch);
    expect(((await calc('ADR', bars(30))).result.at(-1) as { adr: number }).adr).toBeGreaterThan(0);
    expect(fetch).not.toHaveBeenCalled();
    const intraday = bars(30, 3_600_000);
    await calc('ADR', intraday, { extendData: extend({ period: '1h' }) });
    await calc('ADR', intraday, { extendData: extend({ period: '1h' }) });
    expect(fetch).toHaveBeenCalledTimes(1);
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('fetch failed'))));
    expect((await calc('ADR', intraday, { extendData: extend({ symbol: 'TTE', period: '1h' }) })).result).toHaveLength(30);
  });

  it("prices each quarter's figures at every bar, on the chart's close or the main listing's, and draws nothing without figures", async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(JSON.stringify(url.includes('NOPE') ? { error: 'x' } : fundamentals(url.includes('AIR'))), { status: url.includes('NOPE') ? 404 : 200 })));
    const data = bars(20);
    const pe = await calc('PE', data);
    // Priced on the chart: each close over the quarter's EPS; before the first quarter, nothing.
    expect(pe.result[0]).toEqual({ v: 101 / 4, q: '2025-06-30' });
    expect(pe.result[15]).toEqual({ v: 116 / 5, q: '2025-07-10' });
    // Quoted in another currency: the main listing's last close, 80 until 12 July, 120 from then on.
    const otherCurrency = await calc('PE', data, { extendData: extend({ symbol: 'ASML' }) });
    expect(otherCurrency.result[5]).toEqual({ v: 80 / 4, q: '2025-06-30' });
    expect(otherCurrency.result[15]).toEqual({ v: 120 / 5, q: '2025-07-10' });
    const fcf = await calc('FCFY', data);
    // 200 of free cash flow on 100 shares at 105 (index 4), 480 on 100 at 116 (index 15): day by day, in steps at the quarter.
    expect((fcf.result[4] as { v: number }).v).toBeCloseTo((200 / (105 * 100)) * 100);
    expect((fcf.result[15] as { v: number }).v).toBeCloseTo((480 / (116 * 100)) * 100);
    // The revenue growth is the quarter's own, whatever the price.
    const revenue = await calc('REVG', data);
    expect(revenue.result[5]).toEqual({ v: 8, q: '2025-06-30' });
    expect(revenue.result[15]).toEqual({ v: -3, q: '2025-07-10' });
    expect((await calc('OPM', data)).result[15]).toEqual({ v: 10, q: '2025-07-10' });
    expect((await calc('SHARES', data)).result[15]).toEqual({ v: 100, q: '2025-07-10' });
    const ev = await calc('EVEBITDA', data);
    expect((ev.result[15] as { v: number }).v).toBeCloseTo((116 * 100 + 100) / 1000);
    expect((await calc('EVEBITDA', data, { extendData: extend({ symbol: 'NOPE' }) })).result.every((p) => Object.keys(p as object).length === 0)).toBe(true);
  });

  it('draws the FCF yield as an area with a dot and a label per quarter, its move in points from the last one', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(fundamentals(true)))));
    const data = bars(20);
    const fcf = await calc('FCFY', data, { extendData: extend({ symbol: 'MC' }) });
    const { named } = draw('FCFY', fcf, data);
    expect(named('fill').length).toBeGreaterThanOrEqual(2);
    expect(named('arc')).toHaveLength(1);
    // The second quarter's first day (close 111): 480 on 11 100, against 200 on 10 100 the quarter before, a move in points.
    expect(named('fillText').map((c) => c[1])).toEqual(['4.32 (+2.3 pt)', expect.stringMatching(/Jul 25/)]);
    expect(draw('FCFY', { ...fcf, extendData: extend({ hidden: '0' }) }, data).calls).toEqual([]);
  });

  it('draws the RSI levels with their band, the Bollinger wash, the fractal diamonds and the opens with their labels', async () => {
    const data = bars(40);
    const levels = [
      { value: 70, color: '#ff0000', visible: true },
      { value: 30, color: '#00ff00', visible: true },
    ];
    const rsi = draw('RSI', { ...(await calc('RSI', data)), extendData: extend({ levels }) }, data);
    expect(rsi.named('fillRect')).toHaveLength(1);
    expect(rsi.named('stroke')).toHaveLength(2);
    expect(draw('RSI', { ...(await calc('RSI', data)), extendData: extend({ collapsed: true }) }, data).calls).toEqual([]);

    const boll = draw('BOLL', await calc('BOLL', data), data);
    expect(boll.named('fill')).toHaveLength(1);
    expect(draw('BOLL', { ...(await calc('BOLL', data)), extendData: extend({ hidden: '0' }) }, data).named('fill')).toHaveLength(0);

    const zigzag = bars(15).map((b, i) => ({ ...b, high: i === 7 ? 200 : 110, low: i === 3 ? 10 : 90 }));
    const fractals = draw('FRACTALS', await calc('FRACTALS', zigzag), zigzag);
    expect(fractals.named('fill').length).toBeGreaterThanOrEqual(2);

    const monthly = bars(70);
    const opens = draw('DWMYO', await calc('DWMYO', monthly), monthly);
    expect(opens.result).toBe(true);
    expect(opens.named('fillText').map((c) => c[1])).toEqual(expect.arrayContaining(['WO', 'MO', 'PWO', 'PMO']));
  });

  it("draws levels from the indicator's own, or the ones given, skipping those hidden", () => {
    const { ctx, named } = canvas();
    drawLevels({ ctx, indicator: { extendData: extend({ colors: [] }) }, bounding, yAxis: { convertToPixel: (v: number) => 400 - v } } as never, {
      levels: [
        { value: 80, color: '#f00', visible: true },
        { value: 20, color: '#0f0', visible: false },
      ],
      color: '#888',
    });
    expect(named('fillRect')).toHaveLength(0);
    expect(named('moveTo')).toEqual([['moveTo', 0, 320.5]]);
  });
});

// A bar's figures in a quarter, every other figure left unknown.
const quarter = (period: string, patch: Record<string, unknown> = {}) => ({
  period, epsTtm: null, pe: null, fcfYieldPct: null, evEbitda: null, revenueGrowthPct: null, operatingMarginPct: null, quarterGrowthPct: null, sequentialGrowthPct: null,
  grossMarginPct: null, fcfMarginPct: null, ruleOf40: null, revenueTtm: null, ps: null, fcfTtm: null, ebitdaTtm: null, shares: null, netDebt: null, ...patch,
});
const stylesOf = (name: string, key: string) => (registered.get(name)!.figures!.find((f) => f.key === key) as { styles: (p: unknown) => Record<string, unknown> }).styles;
const barStyles = { bars: [{ upColor: '#00ff00', downColor: '#ff0000', noChangeColor: '#888888' }], lines: [{ color: '#111111', size: 1 }, { color: '#222222', size: 1 }], circles: [{ upColor: '#333333' }] };
const histogram = (name: string, key: string, now: number, before: number, styles: Record<string, unknown> = {}) =>
  stylesOf(name, key)({ data: { current: { [key]: now }, prev: { [key]: before } }, indicator: { styles }, defaultStyles: barStyles });
const drawWith = (name: string, indicator: Record<string, unknown>, data: KLineData[], yAxis: (v: number) => number, range?: { from: number; to: number }) => {
  const { ctx, calls, named } = canvas();
  const result = registered.get(name)!.draw!({
    ctx: ctx as never,
    chart: { getVisibleRange: () => range ?? { from: 0, to: data.length }, getBarSpace: () => ({ halfGapBar: 2 }), getDataList: () => data, getPeriod: () => ({ span: 1, type: 'day' }) } as never,
    indicator: indicator as never,
    bounding: bounding as never,
    xAxis: { convertToPixel: (i: number) => i * 10 } as never,
    yAxis: { convertToPixel: yAxis } as never,
  });
  return { result, calls, named };
};

describe('the volatility now', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reads the ATR of the bars shown and the ADR of the same bars on a daily chart, in price', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const data = bars(30);
    const { atr, adr } = await volatilityNow(data, 'VNOW', '1D');
    expect(atr).toBeCloseTo(4);
    expect(adr).toBeCloseTo((averageDailyRange(data, 20).at(-1)!.adr! / 100) * 130);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('reads the ADR from the daily bars on an intraday chart, and from the chart itself when they cannot be had', async () => {
    const daily = bars(30);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(daily.map(({ timestamp, ...b }) => ({ time: timestamp, ...b }))))));
    // Twenty-five days of hourly bars, tighter than the daily ones.
    const intraday = bars(25 * 24, 3_600_000).map((b) => ({ ...b, high: b.close + 0.5, low: b.close - 0.5 }));
    const close = intraday.at(-1)!.close;
    const fromDaily = await volatilityNow(intraday, 'VNOW2', '1h');
    expect(fromDaily.adr).toBeCloseTo((averageDailyRange(daily, 20).at(-1)!.adr! / 100) * close);
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('fetch failed'))));
    const fallen = await volatilityNow(intraday, 'VNOW3', '1h');
    const own = (averageDailyRange(intraday, 20).at(-1)!.adr! / 100) * close;
    expect(fallen.adr).toBeCloseTo(own);
    expect(fallen.adr).not.toBeCloseTo(fromDaily.adr!);
  });

  it('knows neither while the bars are too few, nor without any bar', async () => {
    expect(await volatilityNow(bars(3), 'VNOW', '1D')).toEqual({ atr: null, adr: null });
    expect(await volatilityNow([], 'VNOW', '1D')).toEqual({ atr: null, adr: null });
  });
});

describe('the histograms’ tones', () => {
  it('paints a MACD bar in its sign’s colour, full while it grows away from zero and dimmed as it shrinks back', () => {
    expect(histogram('MACD', 'macd', 2, 1)).toEqual({ color: '#00ff00', borderColor: '#00ff00' });
    // Dimmed, its border keeps the full colour, which the value's tag on the axis takes.
    expect(histogram('MACD', 'macd', 1, 2)).toEqual({ color: 'rgba(0, 255, 0, 0.65)', borderColor: '#00ff00' });
    expect(histogram('MACD', 'macd', -2, -1).color).toBe('#ff0000');
    expect(histogram('MACD', 'macd', -1, -2)).toEqual({ color: 'rgba(255, 0, 0, 0.65)', borderColor: '#ff0000' });
    // Back to zero from a bar: the neutral colour, dimmed as any bar shrinking.
    expect(histogram('MACD', 'macd', 0, 1)).toEqual({ color: 'rgba(136, 136, 136, 0.65)', borderColor: '#888888' });
    expect(histogram('MACD', 'macd', 0, 0).color).toBe('#888888');
    // A bar equal to the one before counts as growing.
    expect(histogram('MACD', 'macd', 1, 1).color).toBe('#00ff00');
    // A folded pane's bars stay transparent, shrinking too.
    expect(histogram('MACD', 'macd', 1, 2, { bars: [{ upColor: 'transparent' }] })).toEqual({ color: 'transparent', borderColor: 'transparent' });
  });

  it("takes the trader's bar colours over the defaults", () => {
    expect(histogram('MACD', 'macd', 1, 2, { bars: [{ upColor: '#abcdef' }] })).toEqual({ color: 'rgba(171, 205, 239, 0.65)', borderColor: '#abcdef' });
    // No bar at hand yet: zero.
    expect(stylesOf('MACD', 'macd')({ data: {}, indicator: {}, defaultStyles: barStyles }).color).toBe('#888888');
  });

  it('measures the Awesome Oscillator on the median price, its bars painted the same way', async () => {
    const { result } = await calc('AO', bars(40));
    expect(result[32]).toEqual({});
    // The price climbs by one a bar: the averages of 5 and 34 bars stand 14.5 apart.
    expect((result.at(-1) as { ao: number }).ao).toBeCloseTo(14.5);
    expect(histogram('AO', 'ao', 1, 2)).toEqual({ color: 'rgba(0, 255, 0, 0.65)', borderColor: '#00ff00' });
  });

  it('paints the Elliott Wave Oscillator the same way, and dashes its bands in the lines’ colours', () => {
    expect(histogram('EWO', 'ewo', 3, 1).color).toBe('#00ff00');
    expect(histogram('EWO', 'ewo', 0.9, 1.2)).toEqual({ color: 'rgba(0, 255, 0, 0.65)', borderColor: '#00ff00' });
    expect(histogram('EWO', 'ewo', -1, -3)).toEqual({ color: 'rgba(255, 0, 0, 0.65)', borderColor: '#ff0000' });
    expect(histogram('EWO', 'ewo', 0, 0).color).toBe('#888888');
    expect(stylesOf('EWO', 'upper')({ indicator: { styles: {} }, defaultStyles: barStyles })).toEqual({ color: '#111111', size: 1, style: 'dashed', dashedValue: [4, 4] });
    expect(stylesOf('EWO', 'lower')({ indicator: { styles: { lines: [{}, { color: '#abcdef', size: 2 }] } }, defaultStyles: barStyles })).toEqual({ color: '#abcdef', size: 2, style: 'dashed', dashedValue: [4, 4] });
  });

  it("colours the SAR's dots as the trader set them, else as klinecharts does, and reads its settings in hundredths", async () => {
    expect(stylesOf('SAR', 'sar')({ indicator: { styles: {} }, defaultStyles: barStyles })).toEqual({ color: '#333333' });
    expect(stylesOf('SAR', 'sar')({ indicator: { styles: { circles: [{ upColor: '#abcdef' }] } }, defaultStyles: barStyles })).toEqual({ color: '#abcdef' });
    const data = bars(30);
    expect((await calc('SAR', data, { calcParams: [2, 2, 20] })).result).toEqual(parabolicSar(data, 0.02, 0.02, 0.2));
  });
});

describe('the volatility stops', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('measures the stops in ATR of the bars shown, or in ADR of the same bars on a daily chart', async () => {
    const data = bars(30);
    const atr = await calc('VOLSTOP', data, { calcParams: [0, 20, 1.5] });
    expect(atr.result).toEqual(volatilityStops(data, averageTrueRange(data, 20).map((r) => r.atr), 1.5));
    const adr = await calc('VOLSTOP', data, { calcParams: [1, 20, 2] });
    expect(adr.result).toEqual(volatilityStops(data, adrDistance(data, averageDailyRange(data, 20)), 2));
    expect(adr.result).not.toEqual(atr.result);
  });

  it('reads the ADR from the daily bars on an intraday chart, from the chart itself when they fail', async () => {
    const daily = bars(30);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(daily.map(({ timestamp, ...b }) => ({ time: timestamp, ...b }))))));
    // Hourly bars on the daily set's last days: each takes its day's ADR.
    const intraday = bars(30, 3_600_000).map((b) => ({ ...b, timestamp: b.timestamp + 25 * DAY }));
    const fromDaily = await calc('VOLSTOP', intraday, { calcParams: [1, 20, 1.5], extendData: extend({ symbol: 'VS1', period: '1h' }) });
    const expected = volatilityStops(intraday, adrDistance(intraday, adrFromDaily(intraday, daily, 20)), 1.5);
    expect(expected.at(-1)!.long).toBeDefined();
    expect(fromDaily.result).toEqual(expected);
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('fetch failed'))));
    const long = bars(25 * 24, 3_600_000);
    const fallen = await calc('VOLSTOP', long, { calcParams: [1, 20, 1.5], extendData: extend({ symbol: 'VS2', period: '1h' }) });
    const own = volatilityStops(long, adrDistance(long, averageDailyRange(long, 20)), 1.5);
    expect(own.at(-1)!.long).toBeDefined();
    expect(fallen.result).toEqual(own);
  });
});

describe('the comparative strength’s benchmark', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('reads nothing without a benchmark, or when its bars cannot be had', async () => {
    const fetch = vi.fn(async () => Promise.reject(new TypeError('fetch failed')));
    vi.stubGlobal('fetch', fetch);
    const alone = await calc('RS', bars(30));
    expect(fetch).not.toHaveBeenCalled();
    expect(alone.result.every((p) => Object.keys(p as object).length === 0)).toBe(true);
    const failed = await calc('RS', bars(30), { extendData: extend({ benchmark: 'FAIL' }) });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(failed.result.every((p) => Object.keys(p as object).length === 0)).toBe(true);
  });

  it('keeps the benchmark’s bars a minute, then asks again: its last bar moves with the market', async () => {
    vi.useFakeTimers();
    const fetch = vi.fn(async () => new Response(JSON.stringify(bars(30).map(({ timestamp, ...b }) => ({ time: timestamp, ...b, close: 200 })))));
    vi.stubGlobal('fetch', fetch);
    await calc('RS', bars(30), { extendData: extend({ benchmark: 'QQQ' }) });
    await calc('RS', bars(30), { extendData: extend({ benchmark: 'QQQ' }) });
    expect(fetch).toHaveBeenCalledTimes(1);
    // Another unit of time is another set of bars.
    await calc('RS', bars(30), { extendData: extend({ benchmark: 'QQQ', period: '1h' }) });
    expect(fetch).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(60_001);
    await calc('RS', bars(30), { extendData: extend({ benchmark: 'QQQ' }) });
    expect(fetch).toHaveBeenCalledTimes(3);
  });
});

describe('the fundamentals at each bar', () => {
  const byStock: Record<string, unknown> = {};
  beforeEach(() => vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(JSON.stringify(byStock[new URL(url, 'http://d').searchParams.get('symbol')!])))));
  afterEach(() => vi.unstubAllGlobals());
  const data = bars(20);

  it('falls back on the quarter’s own ratios before the main listing’s first close, and knows nothing without earnings', async () => {
    byStock.FB1 = { currency: 'USD', chartPriced: false, closes: [{ time: data[10]!.timestamp, close: 50 }], quarters: [quarter('2025-06-30', { epsTtm: 5, pe: 25 }), quarter('2025-07-10', { epsTtm: 0, pe: 30 }), quarter('2025-07-15', { epsTtm: null, pe: 31 })] };
    const pe = await calc('PE', data, { extendData: extend({ symbol: 'FB1' }) });
    expect(pe.result[0]).toEqual({ v: 25, q: '2025-06-30' });
    expect(pe.result[9]).toEqual({ v: 25, q: '2025-06-30' });
    // From 11 July: the main listing's close over the EPS; none with earnings at zero or unknown, however the quarter was priced.
    expect(pe.result[10]).toEqual({});
    expect(pe.result[15]).toEqual({});
  });

  it('knows no quarter before the first report', async () => {
    byStock.FB2 = { currency: 'EUR', chartPriced: true, closes: [], quarters: [quarter('2025-07-10', { epsTtm: 5 })] };
    const pe = await calc('PE', data, { extendData: extend({ symbol: 'FB2' }) });
    expect(pe.result[0]).toEqual({});
    expect(pe.result[9]).toEqual({});
    expect(pe.result[10]).toEqual({ v: 111 / 5, q: '2025-07-10' });
  });

  it('prices the FCF yield, the P/S and the EV/EBITDA by the day, or takes the quarter’s own without shares, debt or the denominator', async () => {
    byStock.FB3 = {
      currency: 'EUR', chartPriced: true, closes: [],
      quarters: [
        quarter('2025-06-30', { fcfYieldPct: 2, ps: 3, evEbitda: 4, fcfTtm: 200, revenueTtm: 1000, ebitdaTtm: 500, shares: null, netDebt: null }),
        quarter('2025-07-10', { fcfYieldPct: 2, ps: 3, evEbitda: 4, fcfTtm: null, revenueTtm: null, ebitdaTtm: null, shares: 10, netDebt: 20 }),
        quarter('2025-07-15', { fcfYieldPct: 2, ps: 3, evEbitda: 4, fcfTtm: 200, revenueTtm: 0, ebitdaTtm: 0, shares: 10, netDebt: 20 }),
      ],
    };
    const at = async (name: string) => (await calc(name, data, { extendData: extend({ symbol: 'FB3' }) })).result as { v?: number }[];
    const fcf = await at('FCFY');
    expect(fcf[5]).toEqual({ v: 2, q: '2025-06-30' });
    expect(fcf[10]).toEqual({});
    // 200 on 10 shares at 116: 17,24 %.
    expect(fcf[15]!.v).toBeCloseTo((200 / (116 * 10)) * 100);
    const ps = await at('PS');
    expect(ps[5]).toEqual({ v: 3, q: '2025-06-30' });
    expect(ps[10]).toEqual({});
    expect(ps[15]).toEqual({});
    const ev = await at('EVEBITDA');
    expect(ev[5]).toEqual({ v: 4, q: '2025-06-30' });
    expect(ev[10]).toEqual({});
    expect(ev[15]).toEqual({});
  });

  it("gives the business's own figures, held until the next report", async () => {
    byStock.FB4 = { currency: 'EUR', chartPriced: true, closes: [], quarters: [quarter('2025-06-30', { quarterGrowthPct: 12, sequentialGrowthPct: 3, grossMarginPct: 60, fcfMarginPct: 20, ruleOf40: 44 })] };
    for (const [name, v] of [['REVQ', 12], ['REVQQ', 3], ['GM', 60], ['FCFM', 20], ['R40', 44]] as const) {
      expect((await calc(name, data, { extendData: extend({ symbol: 'FB4' }) })).result[19]).toEqual({ v, q: '2025-06-30' });
    }
    expect((await calc('OPM', data, { extendData: extend({ symbol: 'FB4' }) })).result[19]).toEqual({});
  });
});

describe('a fundamental drawn', () => {
  const data = bars(20);
  const point = (v: number, q: string) => ({ v, q });
  const stepped = (values: (number | null)[], quarters: string[]) => values.map((v, i) => (v === null ? {} : point(v, quarters[i]!)));
  const fundamental = (name: string, result: unknown[], patch: Record<string, unknown> = {}) => ({ ...indicatorOf(name), result, ...patch });

  it('draws the P/E as its line alone: no dot, no label, nothing once folded or unticked', () => {
    const pe = fundamental('PE', stepped([20, 20, 22], ['a', 'a', 'b']));
    const { calls, result } = draw('PE', pe, data);
    expect(result).toBe(false);
    expect(calls.filter((c) => c[0] !== 'measureText')).toEqual([]);
    expect(draw('PE', { ...pe, extendData: extend({ collapsed: true }) }, data).calls).toEqual([]);
    expect(draw('PE', { ...pe, extendData: extend({ hidden: '0' }) }, data).calls).toEqual([]);
  });

  it('closes the area at a gap in the figures and opens it again after, leaving an area open at the end filled', () => {
    const gapped = fundamental('SHARES', stepped([10, 10, null, 12, 12], ['a', 'a', 'x', 'b', 'b']));
    // The area's pieces close; the quarters' dots are arcs, never closed.
    const { named } = draw('SHARES', gapped, data);
    expect(named('closePath')).toHaveLength(2);
    expect(named('moveTo')).toEqual([['moveTo', 0, 400], ['moveTo', 30, 400]]);
    // Ending on a gap: the area closes at the last figure, nothing more to fill.
    expect(draw('SHARES', fundamental('SHARES', stepped([10, 10, null], ['a', 'a', 'x'])), data).named('closePath')).toHaveLength(1);
    expect(draw('SHARES', fundamental('SHARES', [{}, {}]), data).named('closePath')).toHaveLength(0);
  });

  it('dashes a line at zero for a figure that can turn negative, and at 40 for the rule of 40, when it falls in the pane', () => {
    const growth = fundamental('REVG', stepped([5, -3], ['a', 'b']));
    // The pane shows -100 to 300: zero at y = 200.
    const inPane = drawWith('REVG', growth, data, (v) => 200 - v);
    expect(inPane.named('setLineDash')).toEqual([['setLineDash', [3, 4]]]);
    expect(inPane.named('moveTo')).toContainEqual(['moveTo', 0, 200]);
    // Zero at the pane's edge or beyond: no line.
    expect(drawWith('REVG', growth, data, (v) => 400 - v).named('setLineDash')).toEqual([]);
    expect(drawWith('REVG', growth, data, (v) => -10 - v).named('setLineDash')).toEqual([]);
    const rule = fundamental('R40', stepped([44, 38], ['a', 'b']));
    expect(drawWith('R40', rule, data, (v) => 100 - v).named('moveTo')).toContainEqual(['moveTo', 0, 60]);
    // The gross margin has neither.
    expect(drawWith('GM', fundamental('GM', stepped([60], ['a'])), data, (v) => 200 - v).named('setLineDash')).toEqual([]);
  });

  it('puts a dot at each quarter’s first bar, labels the last four only, and says the move on the quarter before', () => {
    const wide = bars(70);
    const values = wide.map((_, i) => 10 + Math.floor(i / 10));
    const quarters = values.map((v) => `q${v}`);
    // Seven quarters of ten bars: a dot where each begins (the first has no bar before it), the last four labelled,
    // two lines each.
    const { named } = draw('GM', fundamental('GM', stepped(values, quarters)), wide);
    expect(named('arc')).toHaveLength(6);
    const labels = named('fillText').map((c) => c[1]);
    expect(labels).toHaveLength(8);
    expect(labels[0]).toBe('13.0 (+1 pt)');
    expect(labels[1]).toMatch(/Jul 25$/);
  });

  it('says the move in percent for a plain figure, nothing on the first quarter or after a quarter at zero', () => {
    // Ten bars a quarter, so that the labels have room; nothing known before the first.
    const values = [null, 4, 5, 0, 3].flatMap((v) => Array<number | null>(10).fill(v));
    const quarters = ['x', 'a', 'b', 'c', 'd'].flatMap((q) => Array<string>(10).fill(q));
    const wide = bars(50);
    const { named } = drawWith('PS', fundamental('PS', stepped(values, quarters)), wide, (v) => 400 - v);
    const labels = named('fillText').map((c) => String(c[1])).filter((_, i) => i % 2 === 0);
    expect(labels).toEqual(['4.0', '5.0 (+25%)', '0.0 (-100%)', '3.0']);
  });

  it('finds the quarter before across a gap in the figures', () => {
    const { named } = draw('GM', fundamental('GM', stepped([50, null, null, 55], ['a', 'x', 'x', 'b'])), data);
    expect(named('fillText').map((c) => c[1])[0]).toBe('55.0 (+5 pt)');
  });

  it('writes a label above its dot in the lower half of the pane and below it in the upper half', () => {
    const low = draw('GM', fundamental('GM', stepped([10, 20], ['a', 'b'])), data);
    // The dot at y = 380: its two lines end above it, the last one written on its baseline.
    expect(low.named('fillText').map((c) => c[3])).toEqual([380 - 10 - 13, 380 - 10]);
    const high = draw('GM', fundamental('GM', stepped([10, 300], ['a', 'b'])), data);
    // The dot at y = 100: its lines hang below it.
    expect(high.named('fillText').map((c) => c[3])).toEqual([100 + 10, 100 + 10 + 13]);
  });

  it('leaves out a label that would run into the one before', () => {
    // Two quarters a bar apart: 10 px between dots, labels 60 px wide.
    const close = draw('GM', fundamental('GM', stepped([10, 20, 30], ['a', 'b', 'c'])), data);
    expect(close.named('arc')).toHaveLength(2);
    expect(close.named('fillText')).toHaveLength(2);
  });

  it('dates the label by the bar, or by the epoch when the result outruns the bars', () => {
    const { named } = draw('GM', fundamental('GM', stepped([10, 20], ['a', 'b'])), [data[0]!]);
    expect(named('fillText').map((c) => c[1])[1]).toBe('Jan 70');
  });

  it('draws only the bars on screen, one each side for the line’s ends', () => {
    const long = fundamental('GM', stepped(Array.from({ length: 20 }, (_, i) => 10 + i), Array.from({ length: 20 }, (_, i) => `q${i}`)));
    expect(drawWith('GM', long, data, (v) => 400 - v, { from: 10, to: 12 }).named('arc')).toHaveLength(5);
  });
});

describe('the drawings of the panes', () => {
  it('shades the volume profile’s rows, the value area stronger, the POC in its own colour, the empty rows skipped', async () => {
    // Two candles far apart over 24 rows: most rows hold nothing.
    const apart = [{ ...bars(1)[0]!, open: 90, close: 92, high: 92, low: 90, volume: 300 }, { ...bars(2)[1]!, open: 110, close: 108, high: 110, low: 108, volume: 100 }];
    const { named } = draw('VRVP', await calc('VRVP', apart), apart);
    const rects = named('fillRect');
    expect(rects.length).toBeGreaterThan(0);
    expect(rects.length).toBeLessThan(48);
    // Hidden buyers and sellers leave nothing to draw; a hidden POC paints its row as the others: two rectangles instead
    // of its one solid.
    expect(draw('VRVP', { ...(await calc('VRVP', apart)), extendData: extend({ hidden: '0,1' }) }, apart).named('fillRect')).toHaveLength(0);
    const noPoc = draw('VRVP', { ...(await calc('VRVP', apart)), extendData: extend({ hidden: '2' }) }, apart);
    expect(noPoc.named('fillRect')).toHaveLength(rects.length + 1);
    // No volume at all: no profile.
    const silent = apart.map((b) => ({ ...b, volume: 0 }));
    expect(draw('VRVP', await calc('VRVP', silent), silent).calls).toEqual([]);
  });

  it('washes the Bollinger channel only with both bands shown and at least two bars of them', async () => {
    const data = bars(40);
    expect(draw('BOLL', { ...(await calc('BOLL', data)), extendData: extend({ hidden: '2' }) }, data).named('fill')).toHaveLength(0);
    expect(draw('BOLL', { ...(await calc('BOLL', data)), extendData: extend({ hidden: '1' }) }, data).named('fill')).toHaveLength(1);
    const few = bars(5);
    expect(draw('BOLL', await calc('BOLL', few), few).named('fill')).toHaveLength(0);
  });

  it('draws the fractal highs and lows each only while its line is ticked', async () => {
    const zigzag = bars(15).map((b, i) => ({ ...b, high: i === 7 ? 200 : 110, low: i === 3 ? 10 : 90 }));
    const fractals = await calc('FRACTALS', zigzag);
    expect(draw('FRACTALS', fractals, zigzag).named('fill')).toHaveLength(2);
    const highsOnly = draw('FRACTALS', { ...fractals, extendData: extend({ hidden: '1' }) }, zigzag);
    expect(highsOnly.named('fill')).toHaveLength(1);
    // Above the high at 200: y = 200 - 5 - 6.
    expect(highsOnly.named('moveTo')[0]).toEqual(['moveTo', 70, 400 - 200 - 11 - 6]);
    const lowsOnly = draw('FRACTALS', { ...fractals, extendData: extend({ hidden: '0' }) }, zigzag);
    expect(lowsOnly.named('moveTo')[0]).toEqual(['moveTo', 30, 400 - 10 + 11 - 6]);
    expect(draw('FRACTALS', { ...fractals, extendData: extend({ hidden: '0,1' }) }, zigzag).calls).toEqual([]);
  });

  it('draws the MFI levels as the RSI’s', async () => {
    const data = bars(40);
    const levels = [{ value: 80, color: '#ff0000', visible: true }, { value: 20, color: '#00ff00', visible: true }];
    const mfi = draw('MFI', { ...(await calc('MFI', data)), extendData: extend({ levels }) }, data);
    expect(mfi.named('fillRect')).toEqual([['fillRect', 0, 320, 800, 60]]);
    expect(mfi.named('stroke')).toHaveLength(2);
  });

  it('draws no band with a single level, and takes the main line’s colour as chosen for it', () => {
    const { ctx, named } = canvas();
    const yAxis = { convertToPixel: (v: number) => 400 - v };
    drawLevels({ ctx, indicator: { extendData: extend({ colors: ['#abcdef'], levels: [{ value: 50, color: '#f00', visible: true }] }) }, bounding, yAxis } as never, { levels: [], color: '#888' });
    expect(named('fillRect')).toHaveLength(0);
    expect(named('stroke')).toHaveLength(1);
    const banded = canvas();
    drawLevels({ ctx: banded.ctx, indicator: { extendData: extend({ colors: ['#abcdef'], levels: [{ value: 70, color: '#f00', visible: true }, { value: 30, color: '#0f0', visible: true }] }) }, bounding, yAxis } as never, { levels: [], color: '#888' });
    expect((banded.ctx as unknown as { fillStyle: string }).fillStyle).toBe(withAlpha('#abcdef', 0.08));
  });
});

describe('the opens drawn', () => {
  // From 1 July 2025: the week and the month both open on Monday 1 September, bar 62.
  const data = bars(63);

  it('leaves out the day’s open on a daily chart, and an open the data does not hold yet', async () => {
    const { named, result } = draw('DWMYO', await calc('DWMYO', data), data);
    expect(result).toBe(true);
    const labels = named('fillText').map((c) => c[1]);
    expect(labels).not.toContain('DO');
    expect(labels).not.toContain('PDO');
    expect(labels).not.toContain('PYO');
    // The year began before the first bar: its open is not in the data, no line is drawn for it.
    expect(labels).toEqual(['WO', 'MO', 'PWO', 'PMO']);
  });

  it('tiles the labels of two opens at one height side by side, from the lines’ end leftwards', async () => {
    const { named } = draw('DWMYO', await calc('DWMYO', data), data);
    const at = Object.fromEntries(named('fillText').map((c) => [c[1], c[2]])) as Record<string, number>;
    // The lines end 56 px past the last bar (x = 620); WO is written there, MO left of it, by its width and a gap.
    expect(at.WO).toBe(620 + 56);
    expect(at.MO).toBe(676 - 2 * 6 - 6);
    // The month's before is alone at its height: at the end.
    expect(at.PMO).toBe(676);
  });

  it('draws each open from the first bar of its period, the opens before dashed, and stops at the pane’s edge', async () => {
    const { named } = draw('DWMYO', await calc('DWMYO', data), data);
    const starts = named('moveTo').map((c) => c[1]);
    // WO and MO start at bar 62 less half a bar; PWO at bar 55 (25 August), PMO at bar 31 (1 August).
    expect(starts).toEqual([618, 618, 548, 308]);
    expect(named('setLineDash').map((c) => c[1])).toEqual([[], [], [], [], [4, 3], [], [4, 3], []]);
    const long = bars(80);
    expect(draw('DWMYO', await calc('DWMYO', long), long).named('lineTo').every((c) => c[1] === 800)).toBe(true);
  });

  it('reads from the daily bars, on an intraday chart, the opens of the periods begun before its first bar', async () => {
    vi.stubGlobal('window', { navigator: { userAgent: 'node' }, dispatchEvent: () => true });
    const day = (time: number, open: number) => ({ time, open, high: open, low: open, close: open, volume: 1 });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify([day(Date.UTC(2024, 11, 31), 50), day(Date.UTC(2025, 0, 2), 60), day(Date.UTC(2025, 6, 1), 70)]))));
    const hours = bars(5, 3_600_000);
    const last = (await calc('DWMYO', hours, { extendData: extend({ symbol: 'OPENS', period: '1h' }) })).result.at(-1);
    expect(last).toMatchObject({ month: 70, year: 60 });
    // No daily bars to be had: none of the four is known.
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('fetch failed'))));
    expect((await calc('DWMYO', hours, { extendData: extend({ symbol: 'NONE', period: '1h' }) })).result.at(-1)).toEqual({ day: undefined, week: undefined, month: undefined, year: undefined });
    vi.unstubAllGlobals();
  });

  describe('of a stock listed during the year', () => {
    // Listed on 1 July 2025, its first bar at 100. The engine's daily bars, and its answer for the ones before them.
    const listed = bars(63);
    const engine = (older: () => Response | Promise<Response>) => {
      const fetch = vi.fn(async (url: unknown) => (String(url).includes('&to=') ? older() : new Response(JSON.stringify(listed.map(({ timestamp, ...b }) => ({ time: timestamp, ...b }))))));
      vi.stubGlobal('fetch', fetch);
      return () => fetch.mock.calls.map(([url]) => String(url)).filter((url) => url.includes('&to='));
    };
    const lastOf = async (symbol: string, period: string, data = listed) => (await calc('DWMYO', data, { extendData: extend({ symbol, period }) })).result.at(-1) as Record<string, number>;
    const hours = bars(5, 3_600_000).map((b) => ({ ...b, timestamp: b.timestamp + 62 * DAY, open: 999 }));
    const none = () => new Response('[]');
    beforeEach(() => vi.stubGlobal('window', { navigator: { userAgent: 'node' }, dispatchEvent: () => true }));
    afterEach(() => vi.unstubAllGlobals());

    it.each(['1D', '1h'])('draws its year from its first day, the broker holding nothing older (%s)', async (period) => {
      const asked = engine(none);
      const data = period === '1D' ? listed : hours;
      const indicator = await calc('DWMYO', data, { extendData: extend({ symbol: `NEW${period}`, period }) });
      expect(indicator.result.at(-1)).toMatchObject({ year: 100 });
      const labels = draw('DWMYO', indicator, data).named('fillText').map((c) => c[1]);
      expect(labels).toContain('YO');
      expect(labels).not.toContain('PYO');
      // Asked once, before its first daily bar.
      await lastOf(`NEW${period}`, period, data);
      expect(asked()).toEqual([expect.stringContaining(`symbol=NEW${period}&period=1D&to=${START}`)]);
    });

    it('leaves the year out when the broker holds older bars, fails to say, or has no older page to give', async () => {
      engine(() => new Response(JSON.stringify([{ time: START - DAY, open: 1, high: 1, low: 1, close: 1, volume: 1 }])));
      expect((await lastOf('OLDER', '1D')).year).toBeUndefined();
      engine(() => new Response(JSON.stringify({ error: 'IBKR does not answer' }), { status: 503 }));
      expect((await lastOf('FAILED', '1D')).year).toBeUndefined();
      // A continuous future's history is one page: nothing before it proves nothing.
      const asked = engine(none);
      expect((await lastOf('NQ1!', '1D')).year).toBeUndefined();
      expect((await lastOf('BTC.USD', '1D')).year).toBeUndefined();
      expect(asked()).toEqual([]);
    });

    it('holds the chart three seconds at most for a late answer, and draws the year once it has come', async () => {
      vi.useFakeTimers();
      try {
        const late = Promise.withResolvers<Response>();
        const asked = engine(() => late.promise);
        const first = lastOf('LATE', '1D');
        await vi.advanceTimersByTimeAsync(3_000);
        expect((await first).year).toBeUndefined();
        // Not waited for again.
        expect((await lastOf('LATE', '1D')).year).toBeUndefined();
        late.resolve(none());
        await vi.advanceTimersByTimeAsync(0);
        expect((await lastOf('LATE', '1D')).year).toBe(100);
        expect(asked()).toHaveLength(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it('asks the broker nothing more for a stock listed long before', async () => {
      const asked = engine(none);
      const long = bars(800).map((b) => ({ ...b, timestamp: b.timestamp - 737 * DAY }));
      expect(await lastOf('LONG', '1D', long)).toMatchObject({ year: expect.any(Number), pyear: expect.any(Number) });
      expect(asked()).toEqual([]);
    });
  });

  it('leaves out an open switched off, and draws one in the trader’s colour, width and dash', async () => {
    const indicator = await calc('DWMYO', data);
    const styles = { lines: [{}, { color: 'transparent' }, { color: '#123456', size: 2, style: 'dashed', dashedValue: [1, 2] }, {}, {}, {}, { color: '#654321', style: 'dashed' }] };
    const { named, calls } = draw('DWMYO', { ...indicator, styles }, data);
    const labels = named('fillText').map((c) => c[1]);
    expect(labels).not.toContain('WO');
    expect(labels).toContain('MO');
    expect(named('setLineDash').map((c) => c[1])).toContainEqual([1, 2]);
    expect(named('setLineDash').map((c) => c[1])).toContainEqual([6, 4]);
    // The month's line two pixels wide, in its colour.
    const monthStroke = calls.findIndex((c) => c[0] === 'fillText' && c[1] === 'MO');
    expect(monthStroke).toBeGreaterThan(0);
  });
});

describe('the Fear & Greed Index, unreachable', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  // The index is kept an hour: the clock is moved past it. Last of the file, the module keeping the failure for its hour.
  it('draws nothing where the engine cannot give it', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 2 * 3_600_000);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'down' }), { status: 502 })));
    const fng = await calc('FNG', bars(3));
    expect(fng.result).toEqual([{}, {}, {}]);
  });
});
