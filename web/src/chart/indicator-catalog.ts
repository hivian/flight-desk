import { z } from 'zod';
import { LOCALE } from '../../../shared/text.ts';
import type { ColorToken, Tokens } from '../tokens.ts';
import { VOLUME_PALETTE, VOLUME_SLOTS } from '../../../shared/volume-classes.ts';
import { DEFAULT_BENCHMARK } from '../../../shared/indicator-values.ts';
import type { AnalysisIndicator, DrawingDash } from '../../../shared/schemas.ts';

// In the order lines take them: yellow comes last, the interface's own colours (the plan's cyan, ink) stay off the chart.
export const SERIES_COLORS = ['series-1', 'series-4', 'series-3', 'series-5', 'series-2', 'series-6', 'ink-2'] as const satisfies readonly ColorToken[];
// The colours that follow the theme: the series the trader picks from, the volume bars' greys, the levels' grey, the
// volume profile's and the period opens' own.
const THEMED_COLORS = [...SERIES_COLORS, 'volume-up', 'volume-down', 'level', 'profile', 'profile-poc', 'open-week', 'open-month'] as const satisfies readonly ColorToken[];
export type ThemedColor = (typeof THEMED_COLORS)[number];
// A validated hue of the theme, or one the trader picked freely.
export type ColorChoice = ThemedColor | `#${string}`;
// A colour as stored: a theme's colour by name, or any other in hex.
export const ColorChoiceSchema = z.union([z.enum(THEMED_COLORS), z.custom<`#${string}`>((v) => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v))]);
const isThemedColor = (color: string): color is ThemedColor => (THEMED_COLORS as readonly string[]).includes(color);
export const resolveColor = (t: Tokens, color: ColorChoice | undefined) => (color === undefined ? t['ink-2'] : isThemedColor(color) ? t[color] : color);

// The indicators' design system: a colour per role, the same in every indicator, so a colour reads the same everywhere.
// An oscillator's own line, and the Bollinger bands, in the ECAM's white; a signal or average, and the middle band, in
// copper; a third line, fractal lows and the volume's average in teal; a reference price (VWAP) in sky blue; up and
// down movement (DMI) in teal and sky blue; levels in the levels' grey.
// Yellow is left to the trader's own choice.
const ROLE = {
  main: 'series-5',
  signal: 'series-1',
  third: 'series-4',
  band: 'series-4',
  reference: 'series-3',
  up: 'series-4',
  down: 'series-3',
} as const satisfies Record<string, ColorToken>;
// The zero line of an oscillator that swings around it (MACD, ROC, AO), dashed like the other levels.
const ZERO = { labels: ['Zero'], defaults: [0], min: -1_000_000, max: 1_000_000 };
// A moving average's colour by its horizon, in bars: short in copper, medium in teal, long in sky blue, very long in white.
const HORIZONS: { upTo: number; color: ThemedColor }[] = [
  { upTo: 21, color: 'series-1' },
  { upTo: 60, color: 'series-4' },
  { upTo: 120, color: 'series-3' },
  { upTo: Number.POSITIVE_INFINITY, color: 'series-5' },
];
const horizonColor = (period: number): ThemedColor => HORIZONS.find((h) => period <= h.upTo)!.color;

export const CATEGORIES = { trend: 'Trend', momentum: 'Momentum', volatility: 'Volatility', volume: 'Volume', sentiment: 'Sentiment', fundamentals: 'Fundamentals' } as const;
export type Category = keyof typeof CATEGORIES;

// choices: a setting picked among names, kept as the index of the one chosen.
export type Param = { label: string; min: number; max: number; step: number; choices?: readonly string[] };
const period = (label = 'Period', max = 500): Param => ({ label, min: 1, max, step: 1 });

type Entry = {
  label: string;
  // Name in the chart legend.
  short: string;
  description: string;
  category: Category;
  pane: 'price' | 'own';
  // Fixed parameters, or a list of periods (one line each) the trader can lengthen.
  params: readonly Param[] | { periods: number };
  defaults: readonly number[];
  // Colourable lines, in klinecharts' figure order; null when the lines follow the periods.
  lines: readonly string[] | null;
  colors?: readonly ColorChoice[];
  // Moving averages: each period's colour follows its horizon rather than its rank.
  colorBy?: 'horizon';
  // Points rather than lines (SAR), or bars: no line width to set.
  dots?: boolean;
  // A histogram in the inks of its sign (gain, loss), not the volume bars' greys.
  signBars?: true;
  // Lines off until the trader ticks them in the settings: offered, not imposed.
  hiddenByDefault?: readonly number[];
  bars?: boolean;
  // Named horizontal levels (the RSI's overbought, middle and oversold), each shown or hidden, valued and coloured.
  levels?: { labels: readonly string[]; defaults: readonly number[]; min: number; max: number };
  // Drawn by the desk itself rather than by klinecharts, the hook leaving these to the indicator's own code: its levels
  // and zone, a companion on the price pane, a legend of its own, what a double click on it hits.
  ownLevels?: true;
  // Decimals of its values in the legend; klinecharts' default otherwise.
  precision?: number;
  // Counted in thousands, millions or billions on its scale (K, M, B).
  bigNumbers?: true;
  companion?: 'candles';
  // Read against another stock the trader picks (an index, a sector), `DEFAULT_BENCHMARK` until then.
  benchmark?: true;
  legend?: 'volume-bars';
  hitTest?: 'volume-profile';
};

export const CATALOG = {
  MA: {
    label: 'Moving averages',
    short: 'SMA',
    description: 'The average close of the last N bars. Price above a rising average means an uptrend.',
    category: 'trend',
    pane: 'price',
    params: { periods: 5 },
    defaults: [20, 50],
    lines: null,
    // Each period in the colour of its horizon: short, medium, long, very long.
    colorBy: 'horizon',
  },
  EMA: {
    label: 'Exponential moving averages',
    short: 'EMA',
    description: 'A moving average that gives the latest bars more weight, so it follows the price more closely.',
    category: 'trend',
    pane: 'price',
    params: { periods: 5 },
    defaults: [9, 21],
    lines: null,
    // Each period in the colour of its horizon: short, medium, long, very long.
    colorBy: 'horizon',
  },
  VWAP: {
    label: 'Session VWAP',
    short: 'VWAP',
    description: 'The average price paid since the day began, weighted by volume. Above it, the day’s buyers are ahead on average; below it, they are losing.',
    category: 'trend',
    pane: 'price',
    params: [],
    defaults: [],
    lines: ['VWAP'],
    colors: [ROLE.reference],
  },
  DWMYO: {
    label: 'Day, week, month, year opens',
    short: 'DO WO MO YO',
    description: 'A line at the first price of the day, week, month and year: levels the price often comes back to. Those of the period before (PDO, PWO, PMO, PYO), dashed, are ticked in the settings.',
    category: 'trend',
    pane: 'price',
    params: [],
    defaults: [],
    lines: ['Day', 'Week', 'Month', 'Year', 'Previous day', 'Previous week', 'Previous month', 'Previous year'],
    colors: ['ink-2', 'open-week', 'open-month', 'series-5', 'ink-2', 'open-week', 'open-month', 'series-5'],
    hiddenByDefault: [4, 5, 6, 7],
  },
  FRACTALS: {
    label: 'Williams fractals',
    short: 'Fractals',
    description: 'A diamond marks a high above the bars on each side, or a low below them: where the price turned. It only shows once the bars on the right have closed.',
    category: 'trend',
    pane: 'price',
    params: [{ label: 'Bars on each side', min: 1, max: 10, step: 1 }],
    defaults: [2],
    lines: ['Highs', 'Lows'],
    colors: [ROLE.signal, ROLE.band],
    dots: true,
  },
  SAR: {
    label: 'Parabolic SAR',
    short: 'SAR',
    description: 'Dots that close in on the price while the trend lasts, and switch sides when it breaks. They can serve as a trailing stop.',
    category: 'trend',
    pane: 'price',
    params: [
      { label: 'Start (hundredths)', min: 1, max: 20, step: 1 },
      { label: 'Step (hundredths)', min: 1, max: 20, step: 1 },
      { label: 'Maximum (hundredths)', min: 1, max: 50, step: 1 },
    ],
    defaults: [2, 2, 20],
    lines: ['Dots'],
    colors: [ROLE.signal],
    dots: true,
  },
  BOLL: {
    label: 'Bollinger Bands',
    short: 'BB',
    description: 'A moving average between two bands, set by how much the price varies. They widen when it moves a lot and tighten when it calms down, often before a big move.',
    category: 'volatility',
    pane: 'price',
    params: [period(), { label: 'Standard deviations', min: 0.5, max: 5, step: 0.1 }],
    defaults: [20, 2],
    lines: ['Upper', 'Middle', 'Lower'],
    // The oscillators' design: the bands as a main line round a washed zone, the average as their signal.
    colors: [ROLE.main, ROLE.signal, ROLE.main],
  },
  VOLSTOP: {
    label: 'ATR / ADR stop',
    short: 'Stop',
    description: 'Where a stop stays clear of ordinary moves: a multiple of the ATR (a bar’s average range) or the ADR (a day’s), below the low for a long, above the high for a short.',
    category: 'volatility',
    pane: 'price',
    params: [{ label: 'Measure', min: 0, max: 1, step: 1, choices: ['ATR', 'ADR'] }, period(), { label: 'Multiple', min: 0.1, max: 10, step: 0.1 }],
    defaults: [1, 20, 1.5],
    lines: ['Long stop', 'Short stop'],
    colors: [ROLE.band, ROLE.signal],
  },
  ADR: {
    label: 'ADR %, average daily range',
    short: 'ADR %',
    description: 'The average gap between a day’s low and high, in %. It tells whether a stop is too tight, or a target too far, for a single day.',
    category: 'volatility',
    pane: 'own',
    params: [period('Days')],
    defaults: [20],
    lines: ['ADR %'],
    colors: [ROLE.main],
  },
  PE: {
    label: 'P/E, price to earnings',
    short: 'P/E',
    description: 'Price divided by earnings per share over the last twelve months. The higher it is, the more the market pays for the earnings; empty on a loss.',
    category: 'fundamentals',
    pane: 'own',
    params: [],
    defaults: [],
    lines: ['P/E'],
    colors: [ROLE.reference],
    precision: 1,
  },
  FCFY: {
    label: 'FCF yield %, free cash flow yield',
    short: 'FCF %',
    description: 'The cash the company makes in twelve months, after its investments, as a % of its market cap. The higher it is, the cheaper the stock.',
    category: 'fundamentals',
    pane: 'own',
    params: [],
    defaults: [],
    lines: ['FCF %'],
    colors: [ROLE.third],
    precision: 2,
  },
  REVG: {
    label: 'Revenue growth, trailing twelve months',
    short: 'Revenue %',
    description: 'Revenue of the last twelve months against the twelve before, in %. Above zero, the business is growing.',
    category: 'fundamentals',
    pane: 'own',
    params: [],
    defaults: [],
    lines: ['Revenue %'],
    colors: [ROLE.main],
    precision: 1,
  },
  REVQ: {
    label: 'Quarterly revenue growth, year on year',
    short: 'Qtr revenue %',
    description: 'The quarter’s revenue against the same quarter last year, in %. The change in points shown at each quarter tells whether growth is speeding up or slowing down.',
    category: 'fundamentals',
    pane: 'own',
    params: [],
    defaults: [],
    lines: ['Qtr revenue %'],
    colors: ['series-4'],
    precision: 1,
  },
  REVQQ: {
    label: 'Revenue growth, quarter on quarter',
    short: 'QoQ revenue %',
    description: 'The quarter’s revenue against the quarter before, in %. Mind seasonal businesses: after a big holiday quarter, the next always looks weak.',
    category: 'fundamentals',
    pane: 'own',
    params: [],
    defaults: [],
    lines: ['QoQ revenue %'],
    colors: ['series-3'],
    precision: 1,
  },
  PS: {
    label: 'P/S, market cap to revenue',
    short: 'P/S',
    description: 'Market cap divided by the last twelve months’ revenue. Useful when earnings are still too small for a P/E; read it with the growth.',
    category: 'fundamentals',
    pane: 'own',
    params: [],
    defaults: [],
    lines: ['P/S'],
    colors: [ROLE.signal],
    precision: 1,
  },
  GM: {
    label: 'Quarterly gross margin',
    short: 'Gross margin %',
    description: 'What is left of the quarter’s revenue after the cost of what was sold, in %. Often the first margin to fall when prices drop.',
    category: 'fundamentals',
    pane: 'own',
    params: [],
    defaults: [],
    lines: ['Gross margin %'],
    colors: ['series-1'],
    precision: 1,
  },
  FCFM: {
    label: 'Free cash flow margin, trailing twelve months',
    short: 'FCF margin %',
    description: 'The share of the last twelve months’ revenue left in cash after running costs and investments, in %.',
    category: 'fundamentals',
    pane: 'own',
    params: [],
    defaults: [],
    lines: ['FCF margin %'],
    colors: [ROLE.third],
    precision: 1,
  },
  R40: {
    label: 'Rule of 40',
    short: 'Rule of 40',
    description: 'Revenue growth plus free cash flow margin. At 40 or more (the dashed line), a growth company is considered healthy.',
    category: 'fundamentals',
    pane: 'own',
    params: [],
    defaults: [],
    lines: ['Rule of 40'],
    colors: [ROLE.main],
    precision: 0,
  },
  OPM: {
    label: 'Operating margin, trailing twelve months',
    short: 'Op. margin %',
    description: 'The share of the last twelve months’ revenue left before interest and taxes, in %. When it shrinks, earnings often follow.',
    category: 'fundamentals',
    pane: 'own',
    params: [],
    defaults: [],
    lines: ['Op. margin %'],
    colors: ['series-2'],
    precision: 1,
  },
  SHARES: {
    label: 'Shares outstanding',
    short: 'Shares (M)',
    description: 'The company’s number of shares, in millions. It falls when the company buys shares back, and rises when it issues new ones, diluting yours.',
    category: 'fundamentals',
    pane: 'own',
    params: [],
    defaults: [],
    lines: ['Shares (M)'],
    colors: ['ink-2'],
    precision: 1,
  },
  EVEBITDA: {
    label: 'EV/EBITDA, enterprise value to EBITDA',
    short: 'EV/EBITDA',
    description: 'Market cap plus net debt, divided by the last twelve months’ earnings before interest, taxes, depreciation and amortisation. The lower it is, the cheaper the company; empty when those earnings are negative.',
    category: 'fundamentals',
    pane: 'own',
    params: [],
    defaults: [],
    lines: ['EV/EBITDA'],
    colors: [ROLE.signal],
    precision: 1,
  },
  RS: {
    label: 'Relative strength against an index',
    short: 'RS',
    description:
      'The stock’s price divided by an index’s or a sector’s (SPY, SMH…). The line rises when the stock does better, even if both are falling.',
    category: 'trend',
    pane: 'own',
    params: [period('Average')],
    defaults: [50],
    lines: ['RS', 'Average'],
    colors: [ROLE.main, ROLE.signal],
    benchmark: true,
    precision: 4,
  },
  ATR: {
    label: 'ATR, average true range',
    short: 'ATR',
    description: 'The average range of a bar, gaps included. A stop closer than one ATR is often hit by an ordinary move.',
    category: 'volatility',
    pane: 'own',
    params: [period()],
    defaults: [14],
    lines: ['ATR'],
    colors: [ROLE.main],
  },
  FNG: {
    label: 'Crypto Fear & Greed Index',
    short: 'Crypto F&G',
    description: 'The crypto market’s mood, from 0 (extreme fear) to 100 (extreme greed), published daily since 2018 by alternative.me. Useful on stocks tied to crypto (MSTR, COIN, IBIT): extreme fear often comes near lows, extreme greed near highs.',
    category: 'sentiment',
    pane: 'own',
    params: [],
    defaults: [],
    lines: ['F&G'],
    colors: [ROLE.main],
    precision: 0,
    levels: { labels: ['Extreme greed', 'Neutral', 'Extreme fear'], defaults: [75, 50, 25], min: 0, max: 100 },
  },
  RSI: {
    label: 'RSI, relative strength index',
    short: 'RSI',
    description: 'Compares recent rises with recent falls, from 0 to 100. By default, above 70 the stock has risen fast (overbought), below 30 it has fallen fast (oversold).',
    category: 'momentum',
    pane: 'own',
    params: [period('Length'), period('RSI average')],
    defaults: [14, 14],
    ownLevels: true,
    lines: ['RSI', 'Average'],
    // TradingView's: a line over a wash of its colour between the levels.
    colors: [ROLE.main, ROLE.signal],
    levels: { labels: ['Overbought', 'Middle', 'Oversold'], defaults: [70, 50, 30], min: 0, max: 100 },
  },
  MFI: {
    label: 'MFI, money flow',
    short: 'MFI',
    description: 'Like the RSI, but each bar counts by its volume. By default, above 80 buying is overheated, below 20 selling is.',
    category: 'volume',
    pane: 'own',
    params: [period('Length')],
    defaults: [14],
    ownLevels: true,
    lines: ['MFI'],
    colors: [ROLE.main],
    levels: { labels: ['Overbought', 'Middle', 'Oversold'], defaults: [80, 50, 20], min: 0, max: 100 },
  },
  MACD: {
    label: 'MACD',
    short: 'MACD',
    description: 'The gap between a fast and a slow average of the price, against its own average, the signal. Above the signal, momentum is turning up; below it, down.',
    category: 'momentum',
    pane: 'own',
    params: [period('Fast'), period('Slow'), period('Signal')],
    defaults: [12, 26, 9],
    lines: ['MACD', 'Signal'],
    colors: [ROLE.main, ROLE.signal],
    signBars: true,
    levels: ZERO,
    // Two decimals, as the other oscillators: klinecharts' four say nothing more.
    precision: 2,
  },
  KDJ: {
    label: 'KDJ stochastic',
    short: 'KDJ',
    description: 'Where the close sits between the lowest price (0) and the highest (100) of the last N bars. K is its smoothed value, D the average of K, and J magnifies the gap between them.',
    category: 'momentum',
    pane: 'own',
    params: [period(), period('K smoothing'), period('D smoothing')],
    defaults: [9, 3, 3],
    lines: ['K', 'D', 'J'],
    // Two decimals, as the other oscillators: klinecharts' four crowd its scale.
    precision: 2,
    colors: [ROLE.main, ROLE.signal, ROLE.third],
    levels: { labels: ['Overbought', 'Middle', 'Oversold'], defaults: [80, 50, 20], min: 0, max: 100 },
  },
  CCI: {
    label: 'CCI',
    short: 'CCI',
    description: 'How far the price is from its average, compared with its usual distance. Beyond +100 or −100 by default, the move is out of the ordinary.',
    category: 'momentum',
    pane: 'own',
    params: [period()],
    defaults: [20],
    lines: ['CCI'],
    // Two decimals, as the other oscillators: klinecharts' four crowd its scale.
    precision: 2,
    colors: [ROLE.main],
    levels: { labels: ['High', 'Zero', 'Low'], defaults: [100, 0, -100], min: -500, max: 500 },
  },
  WR: {
    label: 'Williams %R',
    short: '%R',
    description: 'Where the close sits between the highest price (0) and the lowest (−100) of the last N bars. By default, above −20 the stock is overbought, below −80 oversold.',
    category: 'momentum',
    pane: 'own',
    params: { periods: 3 },
    defaults: [14],
    lines: null,
    // Two decimals, as the other oscillators: klinecharts' four crowd its scale.
    precision: 2,
    colors: [ROLE.main, ROLE.signal, ROLE.third],
    levels: { labels: ['Overbought', 'Middle', 'Oversold'], defaults: [-20, -50, -80], min: -100, max: 0 },
  },
  ROC: {
    label: 'Rate of change',
    short: 'ROC',
    description: 'How much the price has changed over N bars, in %. The further from zero, the faster the move.',
    category: 'momentum',
    pane: 'own',
    params: [period(), period('Average')],
    defaults: [12, 6],
    lines: ['ROC', 'Average'],
    // Two decimals, as the other oscillators: klinecharts' four crowd its scale.
    precision: 2,
    colors: [ROLE.main, ROLE.signal],
    levels: ZERO,
  },
  AO: {
    label: 'Awesome Oscillator',
    short: 'AO',
    description: 'The gap between a fast and a slow average of each bar’s midpoint. Above zero, momentum is up; below, down.',
    category: 'momentum',
    pane: 'own',
    params: [period('Fast'), period('Slow')],
    defaults: [5, 34],
    lines: [],
    signBars: true,
    // Two decimals, as the other oscillators: klinecharts' four crowd its scale.
    precision: 2,
    levels: ZERO,
  },
  EWO: {
    label: 'Elliott Wave Oscillator',
    short: 'EWO',
    description: 'Helps count Elliott waves: the gap between a fast and a slow average of the closes. A bar past the band usually goes with wave 3, the return toward zero with wave 4, and a new price high on a lower bar with the end of wave 5.',
    category: 'momentum',
    pane: 'own',
    params: [period('Fast'), period('Slow'), period('Band window', 1000), { label: 'Bands, % of the extreme', min: 10, max: 100, step: 5 }],
    defaults: [5, 35, 100, 60],
    lines: ['Upper band', 'Lower band'],
    colors: [ROLE.band, ROLE.band],
    bars: true,
    signBars: true,
    precision: 2,
    levels: ZERO,
  },
  DONCH: {
    label: 'Donchian channel',
    short: 'Donchian',
    description: 'The highest high and the lowest low of the last N bars. When the price pushes the upper line up, it is a breakout; the lower line can serve as a trailing stop.',
    category: 'trend',
    pane: 'price',
    params: [period()],
    defaults: [20],
    lines: ['Upper', 'Middle', 'Lower'],
    colors: [ROLE.main, ROLE.signal, ROLE.main],
  },
  DISTHIGH: {
    label: 'Distance from the high',
    short: 'D·PH',
    description: 'How far the price is below its high of the last N bars, in %. On the daily chart, 252 bars make a year.',
    category: 'trend',
    pane: 'own',
    params: [period('Number of bars', 2000)],
    defaults: [252],
    lines: ['%'],
    colors: [ROLE.main],
    precision: 1,
    levels: ZERO,
  },
  DMI: {
    label: 'DMI and ADX',
    short: 'DMI',
    description: '+DI above −DI: buyers lead; the reverse, sellers do. The ADX measures how strong the trend is, up or down: above 25 by default, it is established.',
    category: 'momentum',
    pane: 'own',
    // The ADX smoothed over the DI's own period, as TradingView's default; the ADXR averages it with its value N bars ago.
    params: [period(), period('ADXR lookback')],
    defaults: [14, 6],
    lines: ['+DI', '−DI', 'ADX', 'ADXR'],
    // Two decimals, as the other oscillators: klinecharts' four crowd its scale.
    precision: 2,
    colors: [ROLE.up, ROLE.down, ROLE.main, ROLE.signal],
    levels: { labels: ['Trend established'], defaults: [25], min: 0, max: 100 },
  },
  VOL: {
    label: 'Volume',
    short: 'Vol.',
    description: 'The volume traded during each bar, with its averages. A move on above-average volume carries more weight.',
    category: 'volume',
    pane: 'own',
    params: { periods: 3 },
    defaults: [20],
    lines: null,
    colors: [ROLE.signal, ROLE.band, ROLE.third],
  },
  VRVP: {
    label: 'Volume profile (visible range)',
    short: 'Volume profile',
    description:
      'The volume traded at each price, over the bars on screen. Price often stalls at the POC, the most traded price, and at the edges of the value area, which holds 70% of the volume by default.',
    category: 'volume',
    pane: 'price',
    params: [
      { label: 'Price rows', min: 6, max: 500, step: 1 },
      { label: 'Value area (%)', min: 50, max: 95, step: 1 },
      { label: 'Width (% of the chart)', min: 10, max: 60, step: 1 },
    ],
    defaults: [24, 70, 30],
    hitTest: 'volume-profile',
    lines: ['Buyers', 'Sellers', 'POC'],
    // One blue, its sellers drawn lighter; the point of control in gold.
    colors: ['profile', 'profile', 'profile-poc'],
    bars: true,
  },
  VOLB: {
    label: 'Volume bars',
    short: 'Volume bars',
    description: 'Colours the volume, and the candles that stand out, by how it compares with its average. Churn is a lot of volume for a price that barely moves: buyers and sellers cancel out.',
    category: 'volume',
    pane: 'own',
    params: [
      period('Average'),
      period('Churn window'),
      { label: 'Minimum volume', min: 0, max: 1e9, step: 1 },
      { label: 'High threshold (× average)', min: 1, max: 20, step: 0.1 },
      { label: 'Low threshold (× average)', min: 0.01, max: 1, step: 0.01 },
    ],
    defaults: [20, 30, 0, 3, 0.25],
    companion: 'candles',
    legend: 'volume-bars',
    lines: VOLUME_SLOTS,
    colors: VOLUME_PALETTE,
    bars: true,
  },
  RVOL: {
    label: 'Relative volume',
    short: 'RVOL',
    description:
      'The bar’s volume divided by the usual volume: at 2, twice as many shares trade as usual. Intraday, it compares with the same time of day in earlier sessions.',
    category: 'volume',
    pane: 'own',
    params: [period('Sessions')],
    defaults: [20],
    lines: ['RVOL'],
    colors: [ROLE.main],
    levels: { labels: ['Usual', 'High'], defaults: [1, 2], min: 0, max: 100 },
    precision: 2,
    bars: true,
  },
  CMF: {
    label: 'Chaikin Money Flow',
    short: 'CMF',
    description: 'Shows whether bars close nearer their high or their low, those with more volume counting more. Above zero, buyers dominate; below, sellers.',
    category: 'volume',
    pane: 'own',
    params: [period()],
    defaults: [20],
    lines: ['CMF'],
    colors: [ROLE.main],
    precision: 3,
    levels: ZERO,
  },
  OBV: {
    label: 'On-Balance Volume',
    short: 'OBV',
    description: 'A running total that adds the volume when the price closes higher and subtracts it when it closes lower. Moving with the price, it confirms the trend; moving the other way, it casts doubt on it.',
    category: 'volume',
    pane: 'own',
    params: [period('Average')],
    defaults: [30],
    lines: ['OBV', 'Average'],
    // A running total in shares: whole, in thousands, millions, billions, as the volume.
    precision: 0,
    bigNumbers: true,
    colors: [ROLE.main, ROLE.signal],
  },
} as const satisfies Record<string, Entry>;

export type IndicatorName = keyof typeof CATALOG;
export const INDICATOR_NAMES = Object.keys(CATALOG) as IndicatorName[];
export const isIndicatorName = (id: string): id is IndicatorName => id in CATALOG;
export const entryOf = (name: IndicatorName): Entry => CATALOG[name];

export { DEFAULT_BENCHMARK };

export type IndicatorSetting = {
  name: IndicatorName;
  // What the comparative strength reads the stock against (RS).
  benchmark?: string;
  params: number[];
  colors: ColorChoice[];
  width: number;
  visible: boolean;
  levels?: Level[];
  // The lines unticked in the settings, by index: drawn transparent and left out of the legend.
  hiddenLines?: number[];
  // Each line's stroke by index, plain when absent.
  dashes?: DrawingDash[];
  // A pane of its own folded down to its legend's line.
  collapsed?: boolean;
};

export type Level = { value: number; color: ColorChoice; visible: boolean };
export const LEVEL_COLOR: ColorChoice = 'level';
const defaultLevels = (entry: Entry): Level[] | undefined =>
  entry.levels?.defaults.map((value) => ({ value, color: LEVEL_COLOR, visible: true }));

export const LINE_WIDTHS = [1, 1.5, 2, 3] as const;
export const DEFAULT_WIDTH = 1.5;

export const periodList = (entry: Entry) => ('periods' in entry.params ? entry.params.periods : null);

// Line names for the settings: the periods themselves when the lines follow them.
export const lineLabels = (entry: Entry, params: readonly number[]) => entry.lines ?? params.map(String);

// A line's colour: its role's, or for a moving average its horizon's, unless another line already wears it.
function colorFor(entry: Entry, params: readonly number[], i: number, taken: readonly ColorChoice[]): ColorChoice {
  const wanted = entry.colorBy === 'horizon' ? horizonColor(params[i] ?? 0) : (entry.colors?.[i] ?? SERIES_COLORS[i]!);
  if (entry.colorBy !== 'horizon' || !taken.includes(wanted)) return wanted;
  return SERIES_COLORS.find((c) => !taken.includes(c)) ?? wanted;
}

export function defaultColors(entry: Entry, params: readonly number[]): ColorChoice[] {
  const colors: ColorChoice[] = [];
  for (const i of lineLabels(entry, params).keys()) colors.push(colorFor(entry, params, i, colors));
  return colors;
}

export const defaultSetting = (name: IndicatorName): IndicatorSetting => {
  const entry = entryOf(name);
  return {
    name,
    params: [...entry.defaults],
    colors: defaultColors(entry, entry.defaults),
    width: DEFAULT_WIDTH,
    visible: true,
    ...(entry.levels ? { levels: defaultLevels(entry) } : {}),
    ...(entry.hiddenByDefault ? { hiddenLines: [...entry.hiddenByDefault] } : {}),
  };
};

// Colours stay with their lines: a period added takes the first hue still free, in the fixed order.
// New lines take their default colour (a moving average its horizon's); the ones already there keep theirs.
export function withParams(setting: IndicatorSetting, params: number[]): IndicatorSetting {
  const entry = entryOf(setting.name);
  const colors: ColorChoice[] = [];
  for (const i of lineLabels(entry, params).keys()) {
    colors.push(setting.colors[i] ?? colorFor(entry, params, i, [...colors, ...setting.colors]));
  }
  return { ...setting, params, colors };
}

// A stored setting that no longer fits the catalog falls back to the defaults rather than breaking the chart.
export function sanitize(setting: IndicatorSetting): IndicatorSetting {
  const entry = entryOf(setting.name);
  const periods = periodList(entry);
  const fits = periods !== null
    ? setting.params.length >= 1 && setting.params.length <= periods
    : setting.params.length === entry.defaults.length;
  if (!fits) return defaultSetting(setting.name);
  const levelsFit =
    setting.levels?.length === entry.levels?.defaults.length &&
    (setting.levels ?? []).every((level) => Number.isFinite(level.value));
  const levels = entry.levels && !levelsFit ? { levels: defaultLevels(entry) } : {};
  // Lines added to an indicator since it was saved: its colours kept, the new ones appended, hidden if offered so.
  const wanted = lineLabels(entry, setting.params).length;
  const had = setting.colors.length;
  const colors =
    had === wanted
      ? {}
      : periods === null && had < wanted
        ? { colors: [...setting.colors, ...defaultColors(entry, setting.params).slice(had)], hiddenLines: [...(setting.hiddenLines ?? []), ...(entry.hiddenByDefault ?? []).filter((i) => i >= had)] }
        : { colors: defaultColors(entry, setting.params) };
  return { ...setting, ...levels, ...colors };
}

// The indicators on screen as Hermes reads them, with the trader's settings: one turned off in its settings is not.
export const shownIndicators = (settings: readonly IndicatorSetting[]): AnalysisIndicator[] =>
  settings.filter((s) => s.visible).map((s) => ({ name: s.name, params: [...s.params], ...(s.benchmark ? { benchmark: s.benchmark } : {}) }));

// The settings apart from one another: "RSI 14 · 14" reads as two, not as one number.
export const paramsText = (setting: IndicatorSetting) => {
  const specs = entryOf(setting.name).params;
  const shown = setting.params.map((value, i) => {
    const choices = Array.isArray(specs) ? (specs as readonly Param[])[i]?.choices : undefined;
    return choices?.[value] ?? value.toLocaleString(LOCALE);
  });
  return [...shown, ...(entryOf(setting.name).benchmark ? [setting.benchmark ?? DEFAULT_BENCHMARK] : [])].join(' · ');
};

export const ownsPane = (setting: IndicatorSetting) => entryOf(setting.name).pane === 'own';

// What a pane of its own can do among the others: fold, go up, go down. Nothing for an indicator drawn on the prices.
export type PaneControls = { collapse: boolean; up: boolean; down: boolean };
export function paneControls(list: readonly IndicatorSetting[], name: IndicatorName): PaneControls {
  const panes = list.filter(ownsPane);
  const at = panes.findIndex((setting) => setting.name === name);
  return at < 0 ? { collapse: false, up: false, down: false } : { collapse: true, up: at > 0, down: at < panes.length - 1 };
}

// The panes under the price one follow the list's order: moving one swaps it with its neighbour among them.
export function movePane(list: readonly IndicatorSetting[], name: IndicatorName, step: -1 | 1): IndicatorSetting[] {
  const panes = list.flatMap((setting, index) => (ownsPane(setting) ? [index] : []));
  const at = panes.findIndex((index) => list[index]!.name === name);
  const other = panes[at + step];
  if (at < 0 || other === undefined) return [...list];
  const next = [...list];
  [next[panes[at]!], next[other]] = [next[other]!, next[panes[at]!]!];
  return next;
}
