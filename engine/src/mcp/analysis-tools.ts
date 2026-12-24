import { moveOf, recordOf, RECENT_SCORED, RECORD_MIN_CALLS, hasDetailSection } from '../../../shared/analysis-record.ts';
import { DAY_MS, HOUR_MS } from '../../../shared/time.ts';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { COMPUTED_INDICATORS, DEFAULT_BENCHMARK, indicatorValues } from '../../../shared/indicator-values.ts';
import {
  ANALYSIS_BIASES,
  ANALYSIS_LENGTH_MAX,
  Ticker,
  DRAWING_POINTS,
  DRAWING_TOOLS,
  Drawing,
  Period,
  Preset,
  ChartSession,
  type Account,
  type Bar,
  type ChartAnalysis,
  type ChartView,
  type Company,
  type PriceAlert,
  type Fundamentals, AnalysisPlan, type NewsFeedState, type NewsItem, type AnalysisRequest, QUESTION_MAX, firstIssueWithPath } from '../../../shared/schemas.ts';
import { presetUnder } from '../../../shared/periods.ts';
import { planIssue } from '../../../shared/risk.ts';
import { checkCount, type GuidelineCheck, type PatternCheck } from '../../../shared/elliott-rules.ts';
import { fearGreedAt, type FearGreedPoint } from '../../../shared/fear-greed.ts';
import { SNAP_BARS, SWING_DEGREES, positionsOf, snapTurns, swingsOf, thresholdFor } from '../../../shared/swings.ts';
import { messageOf } from '../../../shared/errors.ts';
import { planIssueMessage } from '../../../shared/copy.ts';
import { DRIFT_DAYS, earningsSurprise } from '../../../shared/earnings.ts';
import { deskDay, deskTime, deskTimeZone } from '../../../shared/time.ts';
import type { AnalysisStore } from '../analysis/analysis-store.ts';
import type { Asked } from '../analysis/ask-hermes.ts';
import type { RequiredIndicator, TemplateKind } from '../analysis/required-indicators.ts';
import type { createDrawingSetStore } from '../drawings/drawing-set-store.ts';
import type { createDrawingStore } from '../drawings/drawing-store.ts';
import { usMarket } from '../broker/alpaca-market.ts';
import { DESK_CLOCK, READ_ONLY, readable, refusal } from './common.ts';
import { DISCREET_NOTE, discreetAccount } from './discreet.ts';
import { language, msg, t, translated } from '../../../shared/i18n.ts';

export const DEFAULT_COUNT = 150;
export const MAX_COUNT = 1000;
export const MAX_INDICATORS = 12;
export const MAX_DRAWINGS = 30;
const QUARTERS_SHOWN = 12;
// The fundamentals the chart shows as indicators: read through get_fundamentals, not computed from the bars.
const FUNDAMENTAL_INDICATORS = ['PE', 'PS', 'FCFY', 'EVEBITDA', 'REVG', 'REVQ', 'REVQQ', 'GM', 'OPM', 'FCFM', 'R40', 'SHARES'];
// The quarters a fundamental analysis reads: two years, enough to see a trend turn.
const FUNDAMENTAL_QUARTERS = 8;
// The crypto Fear & Greed Index: read through get_indicators, from alternative.me rather than the bars.
const FEAR_GREED = 'FNG';
// Among the indicators of every analysis recorded, whether the analyst named it or not, when no template says more.
const ALWAYS_CHOSEN = 'EWO';
// The unit of time read under the one asked, for the sub-waves of the wave in progress: a step that divides it by three
// at least, among the desk's units.
const SUBWAVE_PERIOD: Record<Preset, Preset | null> = { '1m': null, '2m': '1m', '3m': '1m', '5m': '1m', '10m': '3m', '15m': '5m', '30m': '10m', '1h': '15m', '2h': '30m', '3h': '1h', '4h': '1h', '1D': '4h', '1W': '1D', '2W': '1D', '1M': '1W', '3M': '1M', '6M': '1M', '1Y': '3M' };
// The unit of time above the one asked, for the waves of the larger degree: the trend the count sits in.
const UPPER_PERIOD: Record<Preset, Preset | null> = { '1m': '5m', '2m': '10m', '3m': '15m', '5m': '15m', '10m': '1h', '15m': '1h', '30m': '2h', '1h': '4h', '2h': '1D', '3h': '1D', '4h': '1D', '1D': '1W', '1W': '1M', '2W': '1M', '1M': '3M', '3M': '1Y', '6M': '1Y', '1Y': null };
// The bars as rows, their columns named once: a third of the keyed objects' length. The analyses read about 65 000
// tokens of tool results each (1 Dec. 2026), bars and indicators most of them.
const BAR_COLUMNS = ['time', 'open', 'high', 'low', 'close', 'volume'] as const;
// Prices and volumes rid of their float noise; indicator values to six significant digits, enough for any reading (a
// line may hold words too: a volume bar's class).
const rounded = (value: number) => Math.round(value * 1e4) / 1e4;
const tidy = <T,>(value: T): T | number | null => (typeof value !== 'number' ? value : Number.isFinite(value) ? Number(value.toPrecision(6)) : null);
const barRows = (bars: readonly Bar[]) => bars.map((bar) => [DESK_CLOCK.format(bar.time), rounded(bar.open), rounded(bar.high), rounded(bar.low), rounded(bar.close), rounded(bar.volume)]);
// The pack's bars on the unit asked: the range the trader looked at with context before it, within these bounds; and
// the latest bars of the sub-wave unit.
const PACK_BARS = { min: 150, max: MAX_COUNT, before: 100 };
const PACK_SUBWAVE_BARS = 150;
// The rows the pack gives on the unit asked; more than the bars read when the history is shorter.
function packCount(bars: readonly Bar[], visible: ChartAnalysis['visible']): number {
  const first = visible ? bars.findIndex((bar) => bar.time >= visible.from) : -1;
  const wanted = first < 0 ? PACK_BARS.min : bars.length - first + PACK_BARS.before;
  return Math.max(PACK_BARS.min, Math.min(PACK_BARS.max, wanted));
}
// The bars read before the first one an indicator is given on: enough for an RSI, a MACD or an EWO to settle; a longer
// average stays null where its window is not full.
const WARM_UP = 100;
// The pages of history one read asks the broker for, at most. A thousand bars take four on any unit (about 250 a page
// from 30m to 4h, 500 and more elsewhere); twice that leaves room for thin pages. Each page is one of IBKR's historical
// requests, which it paces (about 60 in ten minutes); a call reads three units at most (the pack).
export const MAX_PAGES = 8;

type BarsRead = { bars: Bar[]; start: boolean; stopped?: { reason: 'cap' } | { reason: 'failed'; error: string } };

// A stock's bars from the latest page back, page after page as the chart loads them when the trader scrolls (each page
// the bars before the oldest one held), until `enough` says so, the history starts (`start`), the cap is reached or a
// page fails (`stopped`). The latest page failing fails the read.
async function readBack(page: (to?: number) => Promise<Bar[]>, enough: (bars: Bar[]) => boolean): Promise<BarsRead> {
  let bars = await page();
  for (let pages = 1; bars.length > 0 && !enough(bars); pages++) {
    if (pages === MAX_PAGES) return { bars, start: false, stopped: { reason: 'cap' } };
    const first = bars[0]!.time;
    const older = await page(first).then((got) => got.filter((bar) => bar.time < first), messageOf);
    if (typeof older === 'string') return { bars, start: false, stopped: { reason: 'failed', error: older } };
    if (older.length === 0) return { bars, start: true };
    bars = [...older, ...bars];
  }
  return { bars, start: bars.length === 0 };
}

// What a tool read, beside the bars it gives: the first and last of them, and whether the stock's history goes back
// further (`complete` only once the desk asked further back and got nothing); a read cut short says why, and that the
// bars asked before its first one are missing.
function readOf(shown: readonly Bar[], { bars, start, stopped }: BarsRead) {
  const first = shown[0];
  const last = shown.at(-1);
  return {
    from: first && DESK_CLOCK.format(first.time),
    to: last && DESK_CLOCK.format(last.time),
    history: start && first?.time === bars[0]?.time ? ('complete' as const) : ('more' as const),
    ...(stopped && bars[0] ? { incomplete: { ...stopped, ...(stopped.reason === 'cap' ? { pages: MAX_PAGES } : {}), missingBefore: DESK_CLOCK.format(bars[0].time) } } : {}),
  };
}
const READ_DESCRIPTION = `Each read says what it holds: \`from\` and \`to\`, its first and last bar (${deskTimeZone}); \`history\`: complete when its first bar is the first of the stock's history on that unit, more when the history may go back further (older bars exist, or the desk did not ask that far: never say the chart or the stock starts where your read starts); and \`incomplete\` when the desk could not read as far back as asked: \`reason\` cap (the desk reads ${MAX_PAGES} pages of history per unit read: ask for fewer bars, or a larger unit) or failed (\`error\`, the broker's), the bars asked before \`missingBefore\` missing.`;
// A pattern as the analyst weighs it: one that fits, its guidelines met and missed with their ratios; one that does
// not, the rules it breaks. The guidelines of a pattern refused only lengthened the reading.
const guidelineText = ({ guideline, value }: GuidelineCheck) => (value ? `${guideline} (${value})` : guideline);
const weighed = ({ pattern, broken, guidelines }: PatternCheck) =>
  broken.length > 0 ? { pattern, broken } : { pattern, met: guidelines.filter((g) => g.met).map(guidelineText), missed: guidelines.filter((g) => !g.met).map(guidelineText) };
// What `get_indicators` may read while analyses are pending: the template's names for an Elliott one, the chart's own
// for a standard one, all of them together when several are pending; null outside any analysis.
function readableIndicators(desk: AnalysisDesk): { names: Set<string>; elliott: boolean } | null {
  // A fundamental analysis reads its figures in the pack, and the chart's for context as it needs: it bounds nothing.
  const pending = desk.analyses.pending().filter((a) => a.kind !== 'fundamental');
  if (pending.length === 0) return null;
  const required = desk.requiredIndicators();
  const names = new Set<string>();
  let elliott = false;
  for (const analysis of pending) {
    if (analysis.kind === 'elliott') {
      elliott = true;
      for (const each of required) names.add(each.name);
    } else for (const each of analysis.indicators) names.add(each.name);
  }
  // An Elliott analysis without a template bounds nothing: the analyst reads what it needs.
  if (elliott && required.length === 0 && pending.every((a) => a.kind === 'elliott')) return null;
  return { names, elliott: elliott && pending.every((a) => a.kind === 'elliott') };
}

// What the analyst does not draw: the anchored VWAP is the trader's, an Elliott reading rests on waves and levels.
const NOT_DRAWN: ReadonlySet<string> = new Set(['anchoredVwap']);
const kept = (drawings: readonly DrawingInput[]) => drawings.filter((d) => !NOT_DRAWN.has(d.tool));
// The two paths every analysis ends on, each a set of drawings of its own in the object tree.
const SCENARIOS = ['haussier', 'baissier'] as const;
const SCENARIO_WORD = translated<Record<(typeof SCENARIOS)[number], string>>({ haussier: msg('haussier'), baissier: msg('baissier') });
const CHOSEN_NAMES: readonly string[] = [...COMPUTED_INDICATORS, FEAR_GREED, ...FUNDAMENTAL_INDICATORS];
// A point in time as the tools give it back: a day, or a day and time, in the desk's zone.
const DESK_MOMENT = /^(\d{4}-\d{2}-\d{2})(?: (\d{2}):(\d{2}))?$/;
// The headlines on the screen: the stock's own over the range in view widened by a week before it, and when that range
// ended more than a week ago, its latest ones too.
const NEWS_SHOWN = 20;
const NEWS_LATEST = 5;
const NEWS_BEFORE_MS = 7 * DAY_MS;

export type AnalysisDesk = {
  analyses: AnalysisStore;
  drawings: ReturnType<typeof createDrawingStore>;
  // The named sets of the object tree: the analysis' two scenarios are saved there.
  drawingSets: ReturnType<typeof createDrawingSetStore>;
  // The indicators an Elliott or a fundamental analysis reads and carries (the chart's template of that name, Elliott by
  // default), with their settings; with an Elliott template, no other indicator is read nor recorded.
  requiredIndicators: (kind?: TemplateKind) => RequiredIndicator[];
  // How the analyst counts, draws and writes an Elliott analysis, with the rules every count is held to (the skill's
  // reference, as Markdown).
  waveReference: () => string;
  // How it reads and writes a fundamental one, given with such a request alone (Markdown too).
  fundamentalGuide: () => string;
  // A page of bars of a stock the desk follows, the latest or the one before `to`, in the hours asked; none for another.
  bars: (symbol: string, period: Period, to?: number, session?: ChartSession) => Promise<Bar[]>;
  // The hours the chart shows now (its RTH / ETH toggle): what a bar tool reads when not told.
  chartSession: () => ChartSession;
  fundamentals: (symbol: string) => Promise<Fundamentals | null>;
  // A company's dated events (its reports with their estimate and outcome), by symbol; null when the desk has none.
  company: (symbol: string) => Promise<Company | null>;
  // The crypto Fear & Greed Index, every day, oldest first.
  fearGreed: () => Promise<FearGreedPoint[]>;
  // The news tab's feed: off without Alpaca's keys, offline, or live; the headlines it holds, newest first.
  news: () => NewsFeedState;
  // A stock's headlines between two moments, newest first, the moment they cover from (the window's start, or the
  // oldest read when there were more), and how many items were left out as noise or unreadable; null without Alpaca's
  // keys.
  stockNews: (symbol: string, from: number, to: number) => Promise<{ items: NewsItem[]; since: number; noise: number; unreadable: number }> | null;
  // The account the desk is on, read in proportions when the trader chose the discreet mode; the price alerts waiting.
  account: () => Account;
  discreet: () => boolean;
  priceAlerts: () => PriceAlert[];
  // What the page talking with Hermes shows (Cmd+E), while it talks; null otherwise.
  talking?: () => ChartView | null;
  onAnswer: (analysis: ChartAnalysis) => void;
  // An analysis asked of Hermes as the desk's buttons ask one: kept as pending and sent to his analysis route.
  ask: (request: AnalysisRequest) => Promise<Asked>;
  // An analysis asked by voice, told to the page talking with Hermes, if one is.
  told?: (text: string) => void;
  now: () => number;
};

const deskMoment = (text: string): number | null => {
  const match = DESK_MOMENT.exec(text.trim());
  return match ? deskTime(match[1]!, Number(match[2] ?? 0), Number(match[3] ?? 0)) : null;
};
export const candlesOf = (bars: readonly Bar[]) => bars.map(({ time, ...bar }) => ({ timestamp: time, ...bar }));
const ELLIOTT_TOOLS = ['elliottImpulse', 'elliottCorrection', 'elliottTriangle', 'elliottCombo', 'elliottTripleCombo'] as const;
type Point = { timestamp: number; value: number };

// A wave count set on the market's turns (each on the high or low of the bar nearby) and held to the reference on both
// price scales: linear (the ratios of price differences, as a regular chart shows them) and logarithmic (the ratios of
// percentage moves, as a log chart shows them). The patterns it fits, the rules the others break, the guidelines, on
// each; a count confirmed on both stands firmer, one confirmed on log alone is read on log. Its last wave runs when it
// ends on the last bar.
function countOn(tool: string, points: readonly Point[], bars: readonly Bar[]) {
  const turns = snapTurns(points, bars);
  const at = positionsOf(turns, bars);
  const running = bars.length > 0 && turns.at(-1)!.timestamp === bars.at(-1)!.time;
  const linear = checkCount(tool, turns.map((turn, i) => ({ value: turn.value, at: at[i]! })), running);
  const log = checkCount(tool, turns.map((turn, i) => ({ value: Math.log(turn.value), at: at[i]! })), running);
  return { turns, running, ...linear, log, fitsAny: linear.fits.length > 0 || log.fits.length > 0 };
}
const SCALE_WORD = { linear: msg('linéaire'), log: msg('log') } as const;

export const IndicatorChoice = z.object({
  name: z.string().describe(`One of: ${COMPUTED_INDICATORS.join(', ')}.`),
  params: z.array(z.number()).max(10).optional().describe('Its settings in the chart\'s order; left out, the desk\'s defaults.'),
  benchmark: z
    .string()
    .max(20)
    .optional()
    .describe(`RS only: the stock or ETF it is read against, one the desk follows (SPY, QQQ, a sector ETF such as SMH, XLV, XSW); ${DEFAULT_BENCHMARK} when left out.`),
});

// A drawing as Hermes gives it: its tool, its points as the desk's days or moments, a text, a look, a pane.
export const DrawingInput = z.object({
  tool: z.enum(DRAWING_TOOLS),
  points: z.array(z.object({ time: z.string(), price: z.number().finite() })).min(1).max(6),
  text: z.string().max(500).optional().describe('The text of a simpleAnnotation or a simpleTag.'),
  style: z
    .record(z.string(), z.unknown())
    .optional()
    .describe(
      'An Elliott wave, all four: { degree (grandSupercycle … subminuette), color (a theme colour, series-1, or a hex), width, line (true, or false for the turns alone) }; an anchoredVwap: { bands: [1, 2] } for its standard-deviation bands; a rect: { extend: none | right | left | both, text, textAlign: left | center | right, textBaseline: top | middle | bottom }; a line (segment, rayLine, straightLine, arrow, horizontal and vertical lines): { text, textAlign: left | center | right, textPosition: above | below }, its label.',
    ),
  pane: z.string().optional().describe('The pane of an indicator to draw on it, pane_<name in lowercase> (pane_rsi); left out, the price chart.'),
});
export type DrawingInput = z.infer<typeof DrawingInput>;
export const DRAWINGS_DESCRIPTION =
  `Each drawing takes as many points as its tool: 1 for horizontalStraightLine, horizontalRayLine, priceLine, verticalStraightLine, simpleAnnotation, simpleTag, anchoredVwap (the VWAP from that bar on: results, a gap, a major high or low); 2 for segment, rayLine, straightLine, arrow, horizontalSegment, fibonacciLine, fibRetracement (A start, B end of the move), rect, priceRange; 3 for parallelStraightLine, priceChannelLine, fibExtension (A, B, C); 4 for elliottCorrection and elliottCombo (origin and three turns); 6 for elliottImpulse, elliottTriangle and elliottTripleCombo (origin and five turns). A point's time is a day (YYYY-MM-DD) or day and time (YYYY-MM-DD HH:mm) in ${deskTimeZone}, as get_bars gives them; a future time projects.`;

// The drawings Hermes gives, checked and built for a stock: each with its tool's number of points, its times read as
// moments of the desk's zone; the first refused stops the lot.
export function parseDrawings(drawings: readonly DrawingInput[], symbol: string): { drawings: Drawing[] } | { error: string } {
  const built: Drawing[] = [];
  for (const [i, drawing] of drawings.entries()) {
    const wanted = DRAWING_POINTS[drawing.tool];
    if (drawing.points.length !== wanted) return { error: t('Tracé {n} ({tool}) : {wanted} point(s) attendu(s), {got} reçu(s).', { n: i + 1, tool: drawing.tool, wanted, got: drawing.points.length }) };
    const points = drawing.points.map((p) => ({ timestamp: deskMoment(p.time), value: p.price }));
    if (points.some((p) => p.timestamp === null)) return { error: t('Tracé {n} : une date n’est ni YYYY-MM-DD ni YYYY-MM-DD HH:mm.', { n: i + 1 }) };
    const parsed = Drawing.safeParse({
      id: randomUUID(),
      symbol,
      tool: drawing.tool,
      points,
      text: drawing.text ?? null,
      ...(drawing.style ? { style: drawing.style } : {}),
      ...(drawing.pane ? { pane: drawing.pane } : {}),
    });
    if (!parsed.success) return { error: t('Tracé {n} refusé : {reason}.', { n: i + 1, reason: firstIssueWithPath(parsed.error, t('invalide')) }) };
    built.push(parsed.data);
  }
  return { drawings: built };
}

const pagesOf = (desk: AnalysisDesk, symbol: string, period: Period, session: ChartSession) => (to?: number) => desk.bars(symbol, period, to, session);
const NO_BARS = msg('Aucune bougie pour {symbol} : le poste ne suit que les valeurs de ses watchlists.');
const BARS_UNAVAILABLE = msg('Bougies de {symbol} indisponibles : {error}');

// The benchmarks' bars one read of the desk takes, each read once by symbol and unit, back to the stock's first bar:
// several comparative strengths, or a pack's units, share them.
function benchmarkReads(desk: AnalysisDesk, session: ChartSession) {
  const kept = new Map<string, Promise<BarsRead>>();
  return (symbol: string, period: Period, since: number) => {
    const key = `${symbol}|${period}`;
    if (!kept.has(key)) kept.set(key, readBack(pagesOf(desk, symbol, period, session), (bars) => bars[0]!.time <= since));
    return kept.get(key)!;
  };
}
type Benchmarks = ReturnType<typeof benchmarkReads>;

// One indicator on a stock's candles, its last `count` values as the chart draws them, or why it cannot be read.
async function indicatorOf(desk: AnalysisDesk, benchmarks: Benchmarks, period: Period, candles: ReturnType<typeof candlesOf>, count: number, { name, params, benchmark }: z.infer<typeof IndicatorChoice>) {
  const shown = candles.slice(-count);
  if (name === FEAR_GREED) {
    const points = await desk.fearGreed().catch(() => []);
    if (points.length === 0) return { name, error: t('L’indice Fear & Greed crypto est indisponible pour le moment.') };
    return { name, lines: { 'F&G': fearGreedAt(points, shown) } };
  }
  // The profile of what is read, as the page's is of what is on screen; the comparative strength against its
  // benchmark's bars, in the same hours.
  const against = name === 'RS' ? benchmark ?? DEFAULT_BENCHMARK : null;
  const read = against ? await benchmarks(against, period, candles[0]!.timestamp).catch(messageOf) : null;
  if (typeof read === 'string') return { name, benchmark: against, error: t(BARS_UNAVAILABLE, { symbol: against ?? '', error: read }) };
  const reference = read ? candlesOf(read.bars) : undefined;
  if (reference?.length === 0) return { name, error: t(NO_BARS, { symbol: against ?? '' }) };
  const values = indicatorValues(name, name === 'VRVP' ? shown : candles, params, { benchmark: reference });
  if (!values) return { name, error: t('Inconnu ici. Indicateurs : {known}.', { known: [...COMPUTED_INDICATORS, FEAR_GREED].join(', ') }) };
  const lines = Object.fromEntries(Object.entries(values.lines).map(([label, line]) => [label, line.slice(-count).map(tidy)]));
  // A benchmark read that starts after the first bar given: the strength is null before its first bar (and its
  // average for its length after), and the read says why it starts there.
  const gap = read && reference && shown[0] && reference[0]!.timestamp > shown[0].timestamp ? { incomplete: { nullBefore: DESK_CLOCK.format(reference[0]!.timestamp), benchmarkRead: readOf(read.bars, read) } } : {};
  return { name, params: params ?? 'défaut', ...(against ? { benchmark: against } : {}), lines, ...gap, ...(values.summary ? { summary: values.summary } : {}) };
}

// The drawings on a stock's chart with their author: the trader's, or Hermes' in an analysis or as he spoke, and
// the set of the object tree each came from. `hidden`: not on screen, hidden in the object tree, or left by an analysis
// the page does not show (it shows one at a time: the one picked, `shownAnalysis`, else the last answered).
function drawingsOf(desk: AnalysisDesk, symbol: string, shownAnalysis?: string | null) {
  const analyses = desk.analyses.forSymbol(symbol);
  const yours = new Set([...analyses.flatMap((a) => a.drawingIds), ...desk.drawings.spokenOn(symbol)]);
  const answered = analyses.filter((a) => a.status === 'done');
  const shown = shownAnalysis === undefined ? (answered[0]?.id ?? null) : shownAnalysis;
  const offScreen = new Set(answered.filter((a) => a.id !== shown).flatMap((a) => a.drawingIds));
  const sets = new Map(desk.drawingSets.list().map((set) => [set.id, set.name]));
  return desk.drawings.forSymbol(symbol).map(({ id, tool, points, text, style, pane, name, hidden, set }) => ({
    id,
    author: yours.has(id) ? 'hermes' : 'trader',
    tool,
    points: points.map((p) => ({ time: DESK_CLOCK.format(p.timestamp), price: p.value })),
    ...(text ? { text } : {}),
    ...(name ? { name } : {}),
    ...(style ? { style } : {}),
    ...(pane ? { pane } : {}),
    ...(set && sets.has(set) ? { set: sets.get(set) } : {}),
    ...(hidden || offScreen.has(id) ? { hidden: true } : {}),
  }));
}

// A part of what the trader sees, with where it comes from; one that cannot be read says why, and leaves the others:
// never an empty part in silence, so that Hermes says what he does not see rather than that there is nothing.
async function part<T extends object>(source: string, read: () => T | Promise<T>) {
  try {
    return { available: true as const, source, ...(await read()) };
  } catch (failure) {
    return { available: false as const, source, reason: messageOf(failure) };
  }
}
const NEWS_SOURCE = 'Alpaca (Benzinga headlines)';
const DATA_SOURCE = 'Eulerpool, the desk\'s data provider';
const NO_NEWS_FEED = msg('Le fil de news est éteint : pas de clé Alpaca sur le poste (Réglages › Données). Dis que tu ne vois pas les news, jamais qu’il n’y en a pas.');
const NO_NEWS_KEY = msg('Pas de clé Alpaca sur le poste (Réglages › Données) : les news ne peuvent pas être lues. Dis que tu ne les vois pas, jamais qu’il n’y en a pas.');
const headlinesOf = (items: readonly NewsItem[]) => items.map(({ headline, createdAt, category, url }) => ({ at: Date.parse(createdAt), headline, category, ...(url ? { url } : {}) }));

// A stock's headlines between two moments, the newest `shown` of them: `from`, `to`, what they cover (from the oldest
// one given when there were more), and `leftOut`, the items Alpaca gave that are not there (noise, or unreadable).
async function headlinesBetween(desk: AnalysisDesk, symbol: string, from: number, to: number, shown: number) {
  const read = await desk.stockNews(symbol, from, to);
  if (!read) throw new Error(t(NO_NEWS_KEY));
  const items = read.items.slice(0, shown);
  const since = read.items.length > shown ? Date.parse(items.at(-1)!.createdAt) : read.since;
  return { from: DESK_CLOCK.format(since), to: DESK_CLOCK.format(to), items: headlinesOf(items), ...(read.noise + read.unreadable > 0 ? { leftOut: { noise: read.noise, unreadable: read.unreadable } } : {}) };
}

// A stock's news on screen: over the range in view and the week before it, and when that range is over a week old,
// the latest ones, read apart: a failure there leaves the range's.
async function newsOn(desk: AnalysisDesk, symbol: string, visible: ChartView['visible']) {
  const now = desk.now();
  const from = (visible?.from ?? now) - NEWS_BEFORE_MS;
  const old = visible !== null && visible.to < now - NEWS_BEFORE_MS;
  const to = old ? visible.to : now;
  const latest = old ? part(NEWS_SOURCE, () => headlinesBetween(desk, symbol, to, now, NEWS_LATEST)) : null;
  const range = await headlinesBetween(desk, symbol, from, to, NEWS_SHOWN);
  return { ...range, ...(latest ? { latest: await latest } : {}) };
}

// The stock in the account: the position and the working orders on it (in proportions in discreet mode), from the
// broker while its positions are known.
function positionOn(desk: AnalysisDesk, symbol: string) {
  const account = desk.account();
  if (!account.connected || account.positionsKnown === false) throw new Error(t('Le courtier ne donne pas les positions en ce moment : la position et les ordres sur {symbol} sont inconnus.', { symbol }));
  const on = <T extends { symbol: string }>(list: readonly T[]) => list.filter((each) => each.symbol === symbol);
  if (!desk.discreet()) return { account: account.mode, held: on(account.positions)[0] ?? null, orders: on(account.orders) };
  const { positions, orders } = discreetAccount(account);
  return { account: account.mode, note: DISCREET_NOTE, held: on(positions)[0] ?? null, orders: on(orders) };
}
const alertsOn = (desk: AnalysisDesk, symbol: string) => ({
  items: desk.priceAlerts().filter((alert) => alert.symbol === symbol).map(({ id, price, direction, note, closeUnit, repeat }) => ({ id, price, direction, closeUnit, repeat, ...(note ? { note } : {}) })),
});

// What the trader sees on the chart, the same for every channel (the voice at the desk, the conversation in the AI
// tab, the analyses): the stock, its unit and hours, the range in view; the bars of that range with context before it,
// in the chart's hours; every indicator shown with its settings and its values on those bars; every drawing on screen;
// the position, the working orders and the price alerts on the stock; its news. Each part says its source and range,
// or why it is not there. `maxRows` bounds the bars, the latest kept: the voice's summary reads fewer pages.
export async function readScreen(desk: AnalysisDesk, view: Omit<ChartView, 'shownAnalysis'> & { shownAnalysis?: string | null }, maxRows = MAX_COUNT) {
  const { symbol, period, session, visible } = view;
  const rowsOf = (bars: readonly Bar[]) => Math.min(maxRows, packCount(bars, visible));
  const read = readBack(pagesOf(desk, symbol, period, session), (bars) => bars.length >= rowsOf(bars) + WARM_UP).then((got) => {
    if (got.bars.length === 0) throw new Error(t(NO_BARS, { symbol }));
    return got;
  });
  const benchmarks = benchmarkReads(desk, session);
  const [bars, indicators, news, drawings, position, alerts] = await Promise.all([
    part(`the desk's broker, ${session} hours`, async () => {
      const got = await read;
      const shown = got.bars.slice(-rowsOf(got.bars));
      return { ...readOf(shown, got), columns: BAR_COLUMNS, rows: barRows(shown) };
    }),
    part(`computed by the desk on those bars, as the chart draws them`, async () => {
      const got = await read;
      const candles = candlesOf(got.bars);
      return { items: await Promise.all(view.indicators.map((choice) => indicatorOf(desk, benchmarks, period, candles, rowsOf(got.bars), choice))) };
    }),
    part(NEWS_SOURCE, () => newsOn(desk, symbol, visible)),
    part('the desk', () => {
      const all = drawingsOf(desk, symbol, view.shownAnalysis);
      const items = all.filter((d) => !d.hidden);
      return { items, hidden: all.length - items.length };
    }),
    part('the broker', () => positionOn(desk, symbol)),
    part('the desk', () => alertsOn(desk, symbol)),
  ]);
  return { usMarket: usMarket(desk.now()), symbol, period, session, visible: visible && { from: DESK_CLOCK.format(visible.from), to: DESK_CLOCK.format(visible.to) }, bars, indicators, drawings, position, alerts, news };
}
export type Screen = Awaited<ReturnType<typeof readScreen>>;
const SCREEN_DESCRIPTION = `what the trader sees on the chart, with \`usMarket\`, the US market now (\`open\` or not) and its next sessions: \`symbol\`, \`period\`, \`session\` (the hours shown: regular, or extended with the pre-market, the after-hours and the night), \`visible\` (the range in view, ${deskTimeZone}); \`bars\`, that range with context before it as rows of \`columns\` [time, open, high, low, close, volume], read in those hours, with its \`from\`, \`to\` and \`history\`; \`indicators\`, every indicator shown with the trader's settings and its values aligned with those rows; \`drawings\`, every drawing on screen (levels, lines, zones, counts) with its points, author and set, and how many are \`hidden\`; \`position\`, the position and working orders on the stock; \`alerts\`, its price alerts; \`news\`, its headlines over the range in view and the week before (\`from\`, \`to\`: what they cover; \`leftOut\`: items Alpaca gave that are not there, noise or unreadable), and the \`latest\` when that range is old, a part of its own. An RS indicator whose benchmark's bars start late says so (\`incomplete.nullBefore\`). Each part has \`available\` and \`source\`; one not available gives its \`reason\`: then you do not see it, say so (« je ne vois pas … »), never fill it in.`;

// Hermes' chart analyses: what it reads (the request, bars, any indicator of the chart on any unit of time, the
// trader's drawings, the fundamentals) and the one thing it writes, its answer with its drawings. Nothing reaches orders.
// The kinds of analysis as the page names them.
const ANALYSIS_KIND_LABEL = translated({ standard: msg('Analyse standard'), elliott: msg('Analyse Elliott'), fundamental: msg('Analyse fondamentale') });

export function registerAnalysisTools(server: McpServer, desk: AnalysisDesk): void {
  const noBars = (symbol: string) => refusal(t(NO_BARS, { symbol }));

  // The bars a wave count is held to: back to its first turn, with the bars nearby it is set on; when the read cannot
  // reach that turn, why, as a refusal's text: a count checked on bars that start after it would be checked wrong.
  async function barsUnder(symbol: string, period: Period, session: ChartSession, earliest: number): Promise<Bar[] | string> {
    const read = await readBack(pagesOf(desk, symbol, period, session), (bars) => bars.filter((bar) => bar.time < earliest).length >= SNAP_BARS);
    const first = read.bars[0];
    if (!first || first.time <= earliest) return read.bars;
    const why = !read.stopped ? t('début de son historique') : read.stopped.reason === 'cap' ? t('{pages} pages d’historique au plus par lecture : compte sur une unité plus grande', { pages: MAX_PAGES }) : t('page précédente en échec : {error}', { error: read.stopped.error });
    return t('Les bougies {period} lues commencent au {from} ({why}) : le point du {time} est avant, le comptage ne peut pas être vérifié.', { period, from: DESK_CLOCK.format(first.time), why, time: DESK_CLOCK.format(earliest) });
  }

  // What get_analysis_request gives, and the pack with it: the request, its conversation, its units.
  function requestOf(analysis: ChartAnalysis) {
    const { visible, requestedAt, ...rest } = analysis;
    const conversation = desk.analyses.conversation(analysis.symbol, requestedAt).map((a) => ({ at: a.requestedAt, period: a.period, question: a.question, bias: a.bias, answer: a.answer }));
    // A standard analysis reads the chart's own indicators; an Elliott or a fundamental one, its template's.
    const requiredIndicators = analysis.kind === 'elliott' || analysis.kind === 'fundamental' ? desk.requiredIndicators(analysis.kind) : [];
    const guide = analysis.kind === 'fundamental' ? { guide: desk.fundamentalGuide() } : {};
    return { ...rest, at: requestedAt, language: language(), subwavePeriod: SUBWAVE_PERIOD[presetUnder(analysis.period)], requiredIndicators, ...guide, ...(visible ? { since: visible.from, until: visible.to } : {}), conversation };
  }

  // The swings of some bars at the three degrees, or at the thresholds asked.
  function degreesOf(bars: readonly Bar[], thresholds?: readonly number[]) {
    const degrees = thresholds ? thresholds.map((threshold, i) => ({ name: `threshold ${i + 1}`, threshold })) : SWING_DEGREES.map(({ name, turns }) => ({ name, threshold: thresholdFor(bars, turns) }));
    return degrees.map(({ name, threshold }) => ({ name, thresholdPct: threshold, swings: swingsOf(bars, threshold) }));
  }

  // A fundamental analysis' figures: the last eight quarters as the chart's indicators read them, and the ratios at
  // today's close (the chart's own close when it quotes the stock in the statements' currency, else the main listing's
  // last; none while the chart's bars are not read); why not, where the data provider has none or fails.
  async function fundamentalsOf(symbol: string, chartClose: number | null) {
    const found = await desk.fundamentals(symbol);
    const last = found?.quarters.at(-1);
    if (!found || !last) throw new Error(t('Pas de fondamentaux pour {symbol}.', { symbol }));
    const close = found.chartPriced ? chartClose : (found.closes.at(-1)?.close ?? null);
    const cap = close !== null && last.shares ? close * last.shares : null;
    const over = (numerator: number | null, denominator: number | null) => (numerator !== null && denominator !== null && denominator > 0 ? tidy(numerator / denominator) : null);
    return {
      currency: found.currency,
      today: {
        close,
        pe: over(close, last.epsTtm),
        ps: over(cap, last.revenueTtm),
        fcfYieldPct: cap !== null && last.fcfTtm !== null ? tidy((last.fcfTtm / cap) * 100) : null,
        evEbitda: cap !== null && last.netDebt !== null ? over(cap + last.netDebt, last.ebitdaTtm) : null,
      },
      quarters: found.quarters.slice(-FUNDAMENTAL_QUARTERS).map((q) => Object.fromEntries(Object.entries(q).map(([key, value]) => [key, tidy(value)]))),
    };
  }

  server.registerTool(
    'request_analysis',
    {
      description:
        "Ask the desk for a full analysis of a stock it follows, as the trader's buttons do: standard (the chart's reading), elliott (the wave count, two scenarios) or fundamental (the business and its price), on a unit of time (1D when none), with a question to focus it or none. The analyst answers on the desk minutes later, and the desk tells the trader (the chart, Discord, the phone): say that it is launched, never wait for it nor run it here. Refused for a stock the desk does not follow.",
      inputSchema: { symbol: Ticker, period: Period.default('1D'), kind: z.enum(['standard', 'elliott', 'fundamental']).default('standard'), question: z.string().trim().max(QUESTION_MAX).optional() },
    },
    async ({ symbol, period, kind, question }) => {
      // Asked by voice on the chart the trader looks at: the analysis reads it as he sees it, its indicators, range and
      // hours.
      const view = desk.talking?.();
      const shown = view?.symbol === symbol && view.period === period ? view : null;
      const session = shown?.session ?? desk.chartSession();
      const bars = await desk.bars(symbol, period, undefined, session).catch(messageOf);
      if (typeof bars === 'string') return refusal(t(BARS_UNAVAILABLE, { symbol, error: bars }));
      if (bars.length === 0) return noBars(symbol);
      const asked = await desk.ask({ symbol, period, kind, question: question ?? '', indicators: shown?.indicators ?? [], visible: shown?.visible ?? null, session });
      if ('error' in asked) return refusal(asked.error);
      desk.told?.(t('{kind} de {symbol} en {period} demandée : la réponse arrivera dans la fenêtre de Hermes.', { kind: ANALYSIS_KIND_LABEL[kind], symbol, period }));
      return readable({ asked: { id: asked.analysis.id, symbol, period, kind }, note: t('Hermes répond sur le poste dans quelques minutes ; le trader en est prévenu.') });
    },
  );

  server.registerTool(
    'get_analysis_request',
    {
      description:
        "A chart analysis the trader asked for, with the chart as it was on screen: its kind (standard: the chart as the trader sees it is the whole brief, its indicators, drawings, unit and bars in view; elliott: the template's indicators, the count and its two scenarios as get_wave_reference says; fundamental: the business and its price, read through the trader's Fonda template and the pack's `fundamentals`, as its `guide` says; chat: a message typed in the conversation, to answer in a few plain lines, no framed analysis), the stock, the unit of time (period) and the unit under it for the sub-waves of a count (subwavePeriod), the hours the chart showed (session: regular, or extended with the pre-market, the after-hours and the night; the pack and the bar tools read them), the bars in view (since, until), the indicators shown with their settings, the indicators the analysis must read and carry (requiredIndicators: the desk's Elliott Wave template on an Elliott analysis, its Fonda template on a fundamental one, with their settings), the question if any, the language the trader reads the desk in (language: fr or en, answer in it); and the conversation on this stock so far, the exchanges before it (question, answer, bias), the oldest first, empty when the trader started afresh; and `screen`, read now in the request's hours: " +
        SCREEN_DESCRIPTION +
        ' Answer it with record_chart_analysis.',
      inputSchema: { id: z.string() },
      annotations: READ_ONLY,
    },
    async ({ id }) => {
      const analysis = desk.analyses.get(id);
      if (!analysis) return refusal(t('Aucune demande d’analyse sous cet id.'));
      return readable({ ...requestOf(analysis), screen: await readScreen(desk, analysis) });
    },
  );

  server.registerTool(
    'get_analysis_pack',
    {
      description:
        `Everything a standard or Elliott analysis reads first, in one call (a chat message takes get_analysis_request and what its question needs): \`request\`, as get_analysis_request gives it; \`usMarket\`, the US market now (\`open\` or not) and its next sessions, the only calendar to quote; \`chart\`, the unit asked: its bars as rows of \`columns\` [time (${deskTimeZone}), open, high, low, close, volume], oldest first, from the range in view's start with context before it (paged back as far as the chart, ${MAX_COUNT} bars at most: a \`from\` after the request's \`since\` means the range in view is longer, read the rest with get_bars \`from\`) to the last bar; read in the request's hours (\`session\`); its swings at three degrees (large, medium, small) on the latest bars read, up to ${MAX_COUNT}, from \`swingsFrom\`; the analysis' indicators with their settings, their values aligned with those bars (the template's on an Elliott analysis, the trader's own on a standard one); \`drawings\`, the chart's levels and counts with their author and set (\`hidden\`: not on the trader's screen); \`position\` and \`alerts\`, the position, working orders and price alerts on the stock; \`news\`, its headlines over the range in view and the week before (\`from\`, \`to\`: what was read; \`latest\` when that range is old; a part not \`available\` gives its \`reason\`: you do not see it, say so); and on an Elliott analysis \`above\`, the unit above (its swings on its latest ${MAX_COUNT} bars, for the waves of the larger degree), and \`subwaves\`, the unit under (its latest bars, swings and the template's indicators); on a fundamental analysis \`fundamentals\`: the last eight quarters as get_fundamentals gives them, and \`today\`, the P/E, P/S, FCF yield and EV/EBITDA at today's close; \`earnings\`, when the desk knows the company: \`lastSurprise\`, the last report's EPS against its estimate (\`pct\`, in percent) while under ${DRIFT_DAYS} days old (a stock tends to drift the surprise's way some sixty sessions after it: a weak but steady wind, weigh it, never lean on it alone), and \`nextReport\`. Every part but \`request\` and \`drawings\` has \`available\` and \`source\`: one the broker or the data provider could not give says why (\`reason\`): you do not see it, say so, never fill it in. Call it in the same turn as get_wave_reference, get_account, get_analysis_record and get_market_context: the message names the stock. get_bars, get_swings and get_indicators remain for what the pack lacks. ${READ_DESCRIPTION}`,
      inputSchema: { id: z.string() },
      annotations: READ_ONLY,
    },
    async ({ id }) => {
      const analysis = desk.analyses.get(id);
      if (!analysis) return refusal(t('Aucune demande d’analyse sous cet id.'));
      const { symbol, period, kind, session } = analysis;
      const elliott = kind === 'elliott';
      const fundamental = kind === 'fundamental';
      const template = desk.requiredIndicators(fundamental ? 'fundamental' : 'elliott');
      // A fundamental analysis finds its template's figures in `fundamentals`; only its price indicators go on the bars.
      const choices = elliott ? (template.length > 0 ? template : [{ name: ALWAYS_CHOSEN }]) : fundamental ? template.filter((c) => !FUNDAMENTAL_INDICATORS.includes(c.name)) : analysis.indicators;
      // A unit of time: its latest bars as rows, its swings on the latest bars read (a thousand at most), the indicators
      // aligned with the rows.
      const unit = async (on: Period, read: BarsRead, count: number, withIndicators: boolean) => {
        const shown = read.bars.slice(-count);
        const swung = read.bars.slice(-MAX_COUNT);
        return {
          period: on,
          session,
          ...readOf(shown, read),
          columns: BAR_COLUMNS,
          bars: barRows(shown),
          swingsFrom: DESK_CLOCK.format(swung[0]!.time),
          degrees: degreesOf(swung),
          ...(withIndicators && choices.length > 0 ? { indicators: await Promise.all(choices.map((choice) => indicatorOf(desk, benchmarks, on, candlesOf(read.bars), count, choice))) } : {}),
        };
      };
      const benchmarks = benchmarkReads(desk, session);
      const upper = elliott ? UPPER_PERIOD[presetUnder(period)] : null;
      const lower = elliott ? SUBWAVE_PERIOD[presetUnder(period)] : null;
      const barsSource = `the desk's broker, ${session} hours`;
      // A unit's bars read, or why not: a stock not followed has none at all.
      const unitRead = async (on: Period, enough: (bars: Bar[]) => boolean) => {
        const read = await readBack(pagesOf(desk, symbol, on, session), enough);
        if (read.bars.length === 0) throw new Error(t(NO_BARS, { symbol }));
        return read;
      };
      // Each part read apart: one the broker or the data provider fails gives its reason, and leaves the others.
      const chartRead = readBack(pagesOf(desk, symbol, period, session), (bars) => bars.length >= packCount(bars, analysis.visible) + WARM_UP);
      const [chart, above, subwaves, company, news] = await Promise.all([
        part(barsSource, async () => {
          const read = await chartRead;
          return read.bars.length > 0 ? unit(period, read, packCount(read.bars, analysis.visible), true) : {};
        }),
        upper
          ? part(barsSource, async () => {
              const read = await unitRead(upper, (bars) => bars.length >= MAX_COUNT);
              const shown = read.bars.slice(-MAX_COUNT);
              return { period: upper, session, ...readOf(shown, read), degrees: degreesOf(shown) };
            })
          : null,
        lower ? part(barsSource, async () => unit(lower, await unitRead(lower, (bars) => bars.length >= PACK_SUBWAVE_BARS + WARM_UP), PACK_SUBWAVE_BARS, true)) : null,
        desk.company(symbol).catch((failure: unknown) => new Error(messageOf(failure))),
        part(NEWS_SOURCE, () => newsOn(desk, symbol, analysis.visible)),
      ]);
      const chartBars = await chartRead.catch(() => null);
      if (chartBars?.bars.length === 0) return noBars(symbol);
      const today = deskDay(desk.now());
      const earnings = () => {
        if (company instanceof Error) return { available: false as const, source: DATA_SOURCE, reason: company.message };
        const surprise = earningsSurprise(company, today);
        return { available: true as const, source: DATA_SOURCE, lastSurprise: surprise && { ...surprise, pct: tidy(surprise.pct) }, nextReport: company?.earnings.find((r) => r.date >= today && r.epsActual === null)?.date ?? null };
      };
      return readable({
        request: requestOf(analysis),
        usMarket: usMarket(desk.now()),
        chart,
        drawings: drawingsOf(desk, symbol),
        position: await part('the broker', () => positionOn(desk, symbol)),
        alerts: await part('the desk', () => alertsOn(desk, symbol)),
        news,
        ...(company ? { earnings: earnings() } : {}),
        ...(fundamental ? { fundamentals: await part(DATA_SOURCE, () => fundamentalsOf(symbol, chartBars?.bars.at(-1)?.close ?? null)) } : {}),
        ...(above ? { above } : {}),
        ...(subwaves ? { subwaves } : {}),
      });
    },
  );

  server.registerTool(
    'get_analysis_record',
    {
      description:
        'Your own record, swing calls only (a daily unit or above; an analysis on an intraday chart is left out): each analysis with a bullish or bearish bias, scored five and twenty sessions after its day on the move of the price from the close of that day (`right`: the price went your way; `averageMovePct` signed your way, in percent); and the calls that gave a plan, by which of its target or stop the daily highs and lows touched first within twenty sessions (`plans.hits`: target, stop, neither; a day touching both counts as the stop). Every figure comes with its count (`calls`); under ' +
          RECORD_MIN_CALLS +
          ' calls a figure is null, too few to read. The recent calls listed. Read it before analysing: where you were wrong lately, and on which stocks.',
      inputSchema: { limit: z.number().int().min(1).max(100).default(RECENT_SCORED) },
      annotations: READ_ONLY,
    },
    async ({ limit }) => {
      const scored = desk.analyses.scored();
      const recent = scored.slice(0, limit).map((call) => ({
        symbol: call.symbol,
        period: call.period,
        bias: call.bias,
        at: call.requestedAt,
        closeAt: call.outcome.closeAt,
        move5Pct: moveOf(call, 5),
        move20Pct: moveOf(call, 20),
        plan: call.outcome.planHit,
      }));
      return readable({ ...recordOf(scored), recent });
    },
  );

  server.registerTool(
    'get_wave_reference',
    {
      description: 'How to count, draw and write an Elliott analysis on the desk, with the wave rules and guidelines every count is held to (Markdown): impulse, diagonal, zigzag, flat, triangle, double and triple patterns. Read it before you count: at the start of an Elliott analysis, and of a standard one when a count is on the chart or asked.',
      annotations: READ_ONLY,
    },
    async () => ({ content: [{ type: 'text' as const, text: desk.waveReference() }] }),
  );

  server.registerTool(
    'get_news',
    {
      description:
        "The headlines the desk's news tab holds (Alpaca's stream), newest first: time, headline, category, the stocks named, url. `symbols` keeps the items naming one of them; `hours` bounds their age (168: the week). For the dossier: the week's news of the stocks held, and the market's with no symbol. Refused while the feed is off (no Alpaca key): then you do not see the news, never say there are none; `feed: offline` when the tab holds what it had before a cut.",
      inputSchema: {
        symbols: z.array(Ticker).max(20).optional(),
        hours: z.number().int().min(1).max(720).default(168),
        limit: z.number().int().min(1).max(50).default(20),
      },
      annotations: READ_ONLY,
    },
    async ({ symbols, hours, limit }) => {
      const feed = desk.news();
      if (feed.state === 'off') return refusal(t(NO_NEWS_FEED));
      const since = desk.now() - hours * HOUR_MS;
      const items = feed.items
        .filter((item) => Date.parse(item.createdAt) >= since && (!symbols || item.symbols.some((s) => symbols.includes(s))))
        .slice(0, limit)
        .map(({ headline, createdAt, url, category, symbols: named }) => ({ at: Date.parse(createdAt), headline, category, symbols: named, url }));
      // Offline, the tab holds what it had: say so beside it.
      return readable({ count: items.length, items, ...(feed.state === 'offline' ? { feed: 'offline', problem: feed.problem } : {}) });
    },
  );

  server.registerTool(
    'get_bars',
    {
      description: `A stock's bars on a unit of time up to the last one, oldest first, as rows of \`columns\`: [time (${deskTimeZone}), open, high, low, close, volume]: the latest \`count\`, or every bar since \`from\` (${MAX_COUNT} at most), paged back through the history as the chart is when the trader scrolls. Units: ${Preset.options.join(', ')}, or any other the trader made, a count and a letter (45m, 6h, 3D). ${READ_DESCRIPTION}`,
      inputSchema: {
        symbol: z.string(),
        period: Period,
        count: z.number().int().min(1).max(MAX_COUNT).default(DEFAULT_COUNT),
        from: z.string().regex(DESK_MOMENT).optional().describe(`A day (YYYY-MM-DD) or moment (YYYY-MM-DD HH:mm) in ${deskTimeZone}, in place of \`count\`: the bars since then, the request's \`since\` for the range in view.`),
        session: ChartSession.optional().describe('The hours read: regular, or extended (pre-market, after-hours, night); left out, the hours the chart shows now (its RTH / ETH toggle, the screen\'s `session`).'),
      },
      annotations: READ_ONLY,
    },
    async ({ symbol, period, count, from, session = desk.chartSession() }) => {
      const since = from === undefined ? null : deskMoment(from)!;
      const read = await readBack(pagesOf(desk, symbol, period, session), (bars) => (since === null ? bars.length >= count : bars.length >= MAX_COUNT || bars[0]!.time <= since));
      if (read.bars.length === 0) return noBars(symbol);
      const shown = since === null ? read.bars.slice(-count) : read.bars.filter((bar) => bar.time >= since).slice(-MAX_COUNT);
      return readable({ symbol, period, session, ...readOf(shown, read), columns: BAR_COLUMNS, bars: barRows(shown) });
    },
  );

  server.registerTool(
    'check_wave_counts',
    {
      description:
        "Check Elliott wave counts against the rules and guidelines of your reference, before you write: every scenario you weigh (the main count, the alternative, a path your text tells in waves), in one call. Each count's turns are set on the high or low of the bar nearby, then the count is held to every pattern its tool draws (five waves: impulse or diagonal; A-B-C: zigzag or flat; A-B-C-D-E: contracting or expanding triangle; W-X-Y and W-X-Y-X-Z: double and triple zigzag or three), by price and by time in bars, on both price scales: linear (fits, patterns: the ratios of price differences, the regular chart) and logarithmic (log.fits, log.patterns: the ratios of percentage moves, the log chart). A count confirmed on both scales stands; one confirmed on one scale alone is said with its scale, log being the one to trust on a move of 30 % and more or over years. It gives the patterns the count fits, the rules each pattern breaks with the ratio measured, and the guidelines met or missed with their ratios. A last wave still running on the last bar is spared the minimums it can still reach; a target ahead of the bars is held to them all. Each pattern comes back either fitting, with the guidelines it meets (`met`) and misses (`missed`), each with its ratio, or refused, with the rules it breaks (`broken`). The structure inside each wave (wave 3 an impulse, wave 2 no triangle) is not checked: read it against the reference. The bars are read back to the earliest turn, page after page; a count that starts before the bars the desk can read (the start of the history, " + MAX_PAGES + ' pages per read, a page failed) is refused, with why.',
      inputSchema: {
        symbol: z.string(),
        period: Period,
        counts: z
          .array(
            z.object({
              name: z.string().trim().min(1).max(80).describe('The scenario as your analysis names it: main count, alternative, bearish path.'),
              tool: z.enum(ELLIOTT_TOOLS),
              points: z.array(z.object({ time: z.string(), price: z.number().finite() })).min(4).max(6),
            }),
          )
          .min(1)
          .max(8),
        session: ChartSession.optional().describe('The hours read: regular, or extended (pre-market, after-hours, night); left out, the hours the chart shows now (its RTH / ETH toggle, the screen\'s `session`).'),
      },
      annotations: READ_ONLY,
    },
    async ({ symbol, period, counts, session = desk.chartSession() }) => {
      const parsed: Point[][] = [];
      for (const [i, count] of counts.entries()) {
        const wanted = DRAWING_POINTS[count.tool];
        if (count.points.length !== wanted) return refusal(t('Tracé {n} ({tool}) : {wanted} point(s) attendu(s), {got} reçu(s).', { n: i + 1, tool: count.tool, wanted, got: count.points.length }));
        const points = count.points.map((p) => ({ timestamp: deskMoment(p.time), value: p.price }));
        if (points.some((p) => p.timestamp === null)) return refusal(t('Tracé {n} : une date n’est ni YYYY-MM-DD ni YYYY-MM-DD HH:mm.', { n: i + 1 }));
        parsed.push(points as Point[]);
      }
      const bars = await barsUnder(symbol, period, session, Math.min(...parsed.flat().map((p) => p.timestamp)));
      if (typeof bars === 'string') return refusal(bars);
      if (bars.length === 0) return noBars(symbol);
      const checked = counts.map((count, i) => {
        const { turns, running, fits, patterns, log } = countOn(count.tool, parsed[i]!, bars);
        return { name: count.name, tool: count.tool, turns: turns.map((turn) => ({ time: turn.timestamp, price: turn.value })), running, fits, patterns: patterns.map(weighed), log: { fits: log.fits, patterns: log.patterns.map(weighed) } };
      });
      return readable({ symbol, period, session, counts: checked });
    },
  );

  server.registerTool(
    'get_swings',
    {
      description:
        `A stock's swings on a unit of time, as a zigzag finds them on its bars: the market's turns, each at its bar's very high or low (times in ${deskTimeZone}), oldest first, alternating high and low, the last one still running. Given at three degrees by default, the largest first (large, medium, small: the thresholds at which the bars give about 6, 10 and 20 turns), or at the thresholds in percent you ask. Count Elliott waves on these turns, the larger degree on the larger swings, never on turns read off the bars by eye. ${READ_DESCRIPTION}`,
      inputSchema: {
        symbol: z.string(),
        period: Period,
        count: z.number().int().min(10).max(MAX_COUNT).default(MAX_COUNT).describe(`How many of the latest bars to read, paged back through the history: ${MAX_COUNT} by default, the whole history on 1W for most stocks, for a count from the start.`),
        thresholds: z.array(z.number().positive().max(80)).min(1).max(5).optional().describe('Thresholds in percent, in place of the three degrees.'),
        session: ChartSession.optional().describe('The hours read: regular, or extended (pre-market, after-hours, night); left out, the hours the chart shows now (its RTH / ETH toggle, the screen\'s `session`).'),
      },
      annotations: READ_ONLY,
    },
    async ({ symbol, period, count, thresholds, session = desk.chartSession() }) => {
      const read = await readBack(pagesOf(desk, symbol, period, session), (bars) => bars.length >= count);
      const bars = read.bars.slice(-count);
      if (bars.length === 0) return noBars(symbol);
      return readable({ symbol, period, session, bars: bars.length, ...readOf(bars, read), degrees: degreesOf(bars, thresholds) });
    },
  );

  server.registerTool(
    'get_indicators',
    {
      description:
        `Any indicator of the desk's chart computed on a stock and a unit of time, as the chart draws it, on the latest \`count\` bars, paged back through the history, computed from ${WARM_UP} bars before them too (warm-up). Each line's values follow \`times\` (${deskTimeZone}), null where not yet defined. VRVP gives the volume profile of the bars returned (POC, value area). FNG gives the crypto Fear & Greed Index of alternative.me at each bar's close, from 0 (extreme fear, 25 and under) to 100 (extreme greed, 76 and over), since February 2018: the crypto market's mood, for a stock tied to it. The fundamentals (P/E, FCF yield, EV/EBITDA, growth, margin, shares) come from get_fundamentals. ${READ_DESCRIPTION}`,
      inputSchema: {
        symbol: z.string(),
        period: Period,
        indicators: z.array(IndicatorChoice).min(1).max(MAX_INDICATORS),
        count: z.number().int().min(1).max(MAX_COUNT).default(DEFAULT_COUNT),
        session: ChartSession.optional().describe('The hours read: regular, or extended (pre-market, after-hours, night); left out, the hours the chart shows now (its RTH / ETH toggle, the screen\'s `session`).'),
      },
      annotations: READ_ONLY,
    },
    async ({ symbol, period, indicators, count, session = desk.chartSession() }) => {
      // While analyses are pending, what may be read is theirs: the template's indicators for an Elliott one, the
      // chart's own for a standard one (the trader's screen is the brief). Nothing bounds a reading outside an analysis.
      const bounds = readableIndicators(desk);
      const outside = bounds ? indicators.filter((i) => !bounds.names.has(i.name)) : [];
      if (outside.length > 0) return refusal(bounds!.elliott ? t('Hors du gabarit Elliott Wave : {names}. Les indicateurs de l’analyse sont ceux du gabarit seulement : {known}.', { names: outside.map((i) => i.name).join(', '), known: [...bounds!.names].join(', ') }) : t('Hors du graphique : {names}. L’analyse standard lit les indicateurs que le trader affiche, seulement : {known}.', { names: outside.map((i) => i.name).join(', '), known: [...bounds!.names].join(', ') || '—' }));
      const read = await readBack(pagesOf(desk, symbol, period, session), (bars) => bars.length >= count + WARM_UP);
      const candles = candlesOf(read.bars);
      if (candles.length === 0) return noBars(symbol);
      const benchmarks = benchmarkReads(desk, session);
      return readable({
        symbol,
        period,
        session,
        ...readOf(read.bars.slice(-count), read),
        times: candles.slice(-count).map((c) => DESK_CLOCK.format(c.timestamp)),
        indicators: await Promise.all(indicators.map((choice) => indicatorOf(desk, benchmarks, period, candles, count, choice))),
      });
    },
  );

  server.registerTool(
    'get_drawings',
    {
      description:
        `The drawings on a stock's chart (levels, trend lines, zones, Fibonacci, Elliott waves, annotations): tool, points (time in ${deskTimeZone}, price), text, name, look, pane, the set of the object tree it came from, who drew it (the trader, or you, hermes, in an analysis of the conversation), and \`hidden\` when it is not on the trader's screen (hidden in the object tree, or left by an analysis the page does not show).`,
      inputSchema: { symbol: z.string() },
      annotations: READ_ONLY,
    },
    async ({ symbol }) => readable(drawingsOf(desk, symbol)),
  );

  server.registerTool(
    'get_screen',
    {
      description: `During a conversation at the desk, ${SCREEN_DESCRIPTION} The system message gives a summary of it; read this for the rest. Refused when no page talks with you: an analysis reads its screen in get_analysis_request.`,
      annotations: READ_ONLY,
    },
    async () => {
      const view = desk.talking?.();
      return view ? readable(await readScreen(desk, view)) : refusal(t('Aucune page ne parle avec toi en ce moment : l’écran d’une analyse se lit dans get_analysis_request.'));
    },
  );

  server.registerTool(
    'get_fundamentals',
    {
      description:
        "A stock's last quarters as the chart's fundamental indicators read them: P/E, P/S (`ps`, on the twelve months' revenue, `revenueTtm`), FCF yield, EV/EBITDA, revenue growth and operating margin over twelve months, the quarter's revenue growth on the same quarter a year before (`quarterGrowthPct`) and on the quarter before (`sequentialGrowthPct`), the quarter's gross margin (`grossMarginPct`), the twelve months' free cash flow margin (`fcfMarginPct`) and the rule of 40 (`ruleOf40`: revenue growth plus that margin), shares and net debt (millions), in its reporting currency. For a fast-growing stock, P/S against the quarter's growth, and whether that growth speeds up, say more than its P/E. None for a stock the data provider does not know (ETFs, indices).",
      inputSchema: { symbol: z.string() },
      annotations: READ_ONLY,
    },
    async ({ symbol }) => {
      const found = await desk.fundamentals(symbol);
      if (!found) return refusal(t('Pas de fondamentaux pour {symbol}.', { symbol }));
      return readable({ symbol, currency: found.currency, quarters: found.quarters.slice(-QUARTERS_SHOWN) });
    },
  );

  server.registerTool(
    'record_chart_analysis',
    {
      description:
        `Record your answer to a chart analysis, once: the analysis (Markdown, in the request's language, in the skill's shape: the verdict in two sentences, then its sections, their headings in that language too (« ## In brief », « ## Levels » as « price — meaning » bullets, « ## Scenarios », « ## Watch »), then every number and technical reading under « ## Detail » (« ## Détail » in French), which the desk folds; on a chat request, a message of the conversation, a plain answer of a few lines instead, no sections: the desk takes it as is), the bias, the indicators you read the chart by (the trader shows them in one click; the request's requiredIndicators are added when left out), the drawings you leave on the chart, and the two scenarios (haussier, baissier): each a set of drawings of its own, the wave count that path implies drawn whole with its key levels, saved in the object tree as a drawing set the trader applies in one click, not drawn on the chart by itself. ${DRAWINGS_DESCRIPTION}`,
      inputSchema: {
        id: z.string(),
        analysis: z.string().trim().min(1).max(ANALYSIS_LENGTH_MAX),
        bias: z.enum(ANALYSIS_BIASES),
        indicators: z.array(IndicatorChoice).max(MAX_INDICATORS).default([]),
        plan: AnalysisPlan.optional().describe(
          'The trade your reading gives on the unit asked, when it gives one: entry (a level to reach, or the price now), stop and target in the stock\'s currency on the side of the bias (a bullish stop below the entry), and the sentence that invalidates the reading. Left out when neutral or when there is no trade. The trader makes the ticket\'s plan of it in one click.',
        ),
        drawings: z.array(DrawingInput).max(MAX_DRAWINGS).default([]),
        scenarios: z
          .array(z.object({ name: z.enum(SCENARIOS), drawings: z.array(DrawingInput).min(1).max(MAX_DRAWINGS) }))
          .max(SCENARIOS.length)
          .default([])
          .describe('The bullish and the bearish paths, one set of drawings each: its wave count whole (checked with check_wave_counts) and the two or three levels that make or break it.'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ id, analysis: text, bias, indicators, plan, drawings, scenarios }) => {
      const request = desk.analyses.get(id);
      if (!request) return refusal(t('Aucune demande d’analyse sous cet id.'));
      if (request.status !== 'pending') return refusal(t('Cette analyse est déjà enregistrée.'));
      if (plan) {
        if (bias === 'neutre') return refusal(t('Un plan va avec un biais haussier ou baissier.'));
        const issue = planIssue({ side: bias === 'haussier' ? 'LONG' : 'SHORT', ...plan });
        if (issue) return refusal(t('Plan refusé : {reason}', { reason: planIssueMessage(issue, bias === 'haussier' ? 'LONG' : 'SHORT') }));
      }
      const unknown = indicators.filter((i) => !CHOSEN_NAMES.includes(i.name));
      if (unknown.length > 0) return refusal(t('Indicateurs inconnus : {names}. Possibles : {known}.', { names: unknown.map((i) => i.name).join(', '), known: CHOSEN_NAMES.join(', ') }));
      // An Elliott analysis carries the desk's Elliott Wave template and nothing else (the Elliott Wave Oscillator alone
      // without a template). A standard one carries the chart's own indicators as they were: showing it changes nothing.
      const templated = request.kind === 'elliott' || request.kind === 'fundamental';
      const required = templated ? desk.requiredIndicators(request.kind as TemplateKind) : [];
      // A fundamental one carries its template, the Fonda one; without it, the indicators the analyst chose.
      if (request.kind === 'fundamental') {
        if (required.length > 0) indicators.splice(0, indicators.length, ...required.map((each) => ({ name: each.name, ...(each.params ? { params: each.params } : {}) })));
      } else if (request.kind !== 'elliott') indicators.splice(0, indicators.length, ...request.indicators.map(({ name, params }) => ({ name, ...(params.length > 0 ? { params } : {}) })));
      else if (required.length > 0) indicators.splice(0, indicators.length, ...required.map((each) => ({ name: each.name, ...(each.params ? { params: each.params } : {}) })));
      else if (!indicators.some((i) => i.name === ALWAYS_CHOSEN)) indicators.push({ name: ALWAYS_CHOSEN });
      // Readable first: the technical reading under its own heading, folded in the desk until the trader wants it. A
      // message of the conversation takes a plain answer, no shape asked.
      if (request.kind !== 'chat' && !hasDetailSection(text)) return refusal(t('L’analyse doit porter sa lecture technique sous un titre « ## Détail » : au-dessus l’essentiel en mots, dessous les chiffres.'));
      const parsedDrawings = parseDrawings(kept(drawings), request.symbol);
      if ('error' in parsedDrawings) return refusal(parsedDrawings.error);
      const built = parsedDrawings.drawings;
      const dropped = drawings.length - kept(drawings).length + scenarios.reduce((sum, s) => sum + s.drawings.length - kept(s.drawings).length, 0);
      const sets: { name: (typeof SCENARIOS)[number]; drawings: Drawing[] }[] = [];
      for (const scenario of scenarios) {
        const parsedScenario = parseDrawings(kept(scenario.drawings), request.symbol);
        if ('error' in parsedScenario) return refusal(t('Scénario {name} : {reason}', { name: SCENARIO_WORD[scenario.name], reason: parsedScenario.error }));
        // A scenario is a count: its waves drawn whole, with the wave tools, not levels alone.
        if (!parsedScenario.drawings.some((d) => d.tool.startsWith('elliott'))) return refusal(t('Scénario {name} : il lui faut son comptage entier, tracé avec un outil de vagues (elliottImpulse, elliottCorrection…), pas seulement des niveaux.', { name: SCENARIO_WORD[scenario.name] }));
        sets.push({ name: scenario.name, drawings: parsedScenario.drawings });
      }
      if (sets.length > 0 && new Set(sets.map((s) => s.name)).size !== sets.length) return refusal(t('Un scénario haussier et un scénario baissier, chacun une fois.'));
      // A wave count set on the market's turns, then held to the rules: one that fits no pattern of its tool records
      // nothing, and the analyst is told which rules each pattern breaks, to count again. The scenarios' counts too.
      const counted = [...built, ...sets.flatMap((s) => s.drawings)].filter((d) => d.tool.startsWith('elliott') && !d.pane);
      const bars = await barsUnder(request.symbol, request.period, request.session, Math.min(...counted.flatMap((d) => d.points.map((p) => p.timestamp)))).catch((failure: unknown) => t(BARS_UNAVAILABLE, { symbol: request.symbol, error: messageOf(failure) }));
      if (typeof bars === 'string') return refusal(bars);
      // No bars (the broker away): the counts cannot be checked, and a refusal says so rather than « fits no pattern ».
      if (bars.length === 0) return noBars(request.symbol);
      const brokenIn = (list: Drawing[], where: string): string[] => {
        const broken: string[] = [];
        for (const drawing of list.filter((d) => d.tool.startsWith('elliott') && !d.pane)) {
          const { turns, patterns, log, fitsAny } = countOn(drawing.tool, drawing.points, bars);
          drawing.points = turns;
          // Kept when it fits a pattern on either scale: a count that only the log chart confirms is a count.
          if (fitsAny) continue;
          const issuesOn = (scale: keyof typeof SCALE_WORD, checks: typeof patterns) => `${t(SCALE_WORD[scale])} : ${checks.map((check) => `${check.pattern} : ${check.broken.join(', ')}`).join(' / ')}`;
          broken.push(t('{where}, tracé {n} ({tool}) : {issues}', { where, n: list.indexOf(drawing) + 1, tool: drawing.tool, issues: `${issuesOn('linear', patterns)} ; ${issuesOn('log', log.patterns)}` }));
        }
        return broken;
      };
      const broken = [...brokenIn(built, t('graphique')), ...sets.flatMap((s) => brokenIn(s.drawings, t('scénario {name}', { name: SCENARIO_WORD[s.name] })))];
      if (broken.length > 0) return refusal(t('Comptage d’Elliott refusé, il n’entre dans aucune figure de son outil sur aucune des deux échelles (les points sont pris aux plus hauts et plus bas des bougies) : {broken}. Vérifie tes scénarios avec check_wave_counts, sur les pivots de get_swings.', { broken: broken.join(' ; ') }));
      const at = desk.now();
      for (const drawing of built) desk.drawings.save(drawing, at);
      // The scenarios land in the object tree, one named set each, the day's set replacing the day before's of the same
      // name; the bullish one is applied on the chart, in place of any set applied before, the bearish one waits for a
      // click in the tree: one scenario on the chart at a time.
      const lastPrice = bars.at(-1)?.close ?? null;
      let shown: (typeof SCENARIOS)[number] | null = null;
      for (const set of sets) {
        const saved = desk.drawingSets.save({ id: randomUUID(), name: t('Elliott {scenario} · {symbol} · {day}', { scenario: SCENARIO_WORD[set.name], symbol: request.symbol, day: deskDay(at) }), symbol: request.symbol, lastPrice, drawings: set.drawings }, at);
        if (set.name !== SCENARIOS[0]) continue;
        desk.drawings.removeOfSets(request.symbol);
        for (const drawing of set.drawings) {
          const applied = { ...drawing, id: randomUUID(), set: saved.id };
          desk.drawings.save(applied, at);
          built.push(applied);
        }
        shown = set.name;
      }
      const answered = desk.analyses.record(id, { answer: text, bias, chosenIndicators: indicators.map((i) => ({ name: i.name, params: i.params ?? [], ...(i.benchmark ? { benchmark: i.benchmark } : {}) })), drawingIds: built.map((d) => d.id), plan: plan ?? null }, at);
      if (!answered) {
        for (const drawing of built) desk.drawings.remove(drawing.id);
        return refusal(t('Cette analyse est déjà enregistrée.'));
      }
      desk.onAnswer(answered);
      return readable({ recorded: true, drawings: built.length, scenarios: sets.map((s) => s.name), shown, ...(dropped > 0 ? { dropped: t('anchoredVwap retirés : {count} (l’analyste n’en pose pas, le trader ancre la sienne).', { count: dropped }) } : {}) });
    },
  );
}
