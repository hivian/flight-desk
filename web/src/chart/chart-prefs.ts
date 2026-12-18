import { z } from 'zod';
import { locale, msg, translated } from '../../../shared/i18n.ts';
import { DRAWING_TOOLS, Period, ChartSession, LineStyle, VwapStyle, RectStyle, DRAWING_DASHES } from '../../../shared/schemas.ts';
import {
  defaultSetting,
  isIndicatorName,
  sanitize,
  ColorChoiceSchema,
  type IndicatorName,
  type IndicatorSetting,
} from './indicator-catalog.ts';
import { migrateIndicator, VERSION } from './chart-prefs-migrations.ts';
import { DEFAULT_ELLIOTT, ElliottLook } from './elliott.ts';
import { DEFAULT_FIB, FibSettings } from './fib.ts';
import { ToolTemplates } from './tool-templates.ts';
import { DEFAULT_LINE, DEFAULT_RECT, DEFAULT_VWAP } from './rect.ts';
import { useRemotePrefs } from '../use-remote-prefs.ts';

export const CANDLE_STYLES = translated({
  candle_solid: msg('Bougies pleines'),
  candle_up_stroke: msg('Bougies creuses'),
  ohlc: msg('Barres OHLC'),
  area: msg('Ligne'),
  hlc_area: msg('Zone HLC'),
} as const);
export type CandleStyle = keyof typeof CANDLE_STYLES;
const CANDLE_STYLE_KEYS = Object.keys(CANDLE_STYLES) as [CandleStyle, ...CandleStyle[]];
const PRICE_SCALES = translated({ normal: msg('Échelle régulière'), logarithm: msg('Échelle logarithmique') } as const);
export type PriceScale = keyof typeof PRICE_SCALES;
const PRICE_SCALE_KEYS = Object.keys(PRICE_SCALES) as [PriceScale, ...PriceScale[]];

// The periods pinned in the top bar until the trader changes them.
const DEFAULT_FAVORITE_PERIODS: Period[] = ['1m', '5m', '15m', '1h', '4h', '1D', '1W'];

// Per viewer, kept in this browser: losing them only brings the defaults back.
export const CHART_STORAGE_KEY = 'flight-desk:chart';

const Color = ColorChoiceSchema;
const IndicatorSetting = z.object({
  name: z.custom<IndicatorName>((value) => typeof value === 'string' && isIndicatorName(value)),
  params: z.array(z.number().finite()),
  colors: z.array(Color),
  width: z.number().positive().max(5),
  visible: z.boolean(),
  // Levels stored in an older shape fall back to the defaults (sanitize), the rest of the setting kept.
  levels: z.array(z.object({ value: z.number().finite(), color: Color, visible: z.boolean() })).optional().catch(undefined),
  hiddenLines: z.array(z.number().int().nonnegative()).optional().catch(undefined),
  dashes: z.array(z.enum(DRAWING_DASHES)).optional().catch(undefined),
  collapsed: z.boolean().optional().catch(undefined),
  benchmark: z.string().min(1).max(20).optional().catch(undefined),
});
// The figures the trade tool may write on its box, each shown or not: its levels' prices, the amounts the target would
// bring and the stop cost, their R, their distance from the entry in percent and in the stock's volatility (ATR, ADR),
// and the shares.
export const PLAN_FIGURES = ['prices', 'amounts', 'r', 'percent', 'atr', 'adr', 'shares'] as const;
export type PlanFigure = (typeof PLAN_FIGURES)[number];
export type PlanInfo = Record<PlanFigure, boolean>;
const allPlanInfo = (shown: boolean): PlanInfo => Object.fromEntries(PLAN_FIGURES.map((figure) => [figure, shown])) as PlanInfo;
const ALL_PLAN_INFO = allPlanInfo(true);
// Once a single switch for all of them: its choice stands for each. A figure added since is shown, the others kept.
// The ATR and the ADR were one figure (`volatility`): its choice stands for both.
const PlanInfoPrefs = z.preprocess(
  (stored) => {
    if (typeof stored === 'boolean') return allPlanInfo(stored);
    if (stored && typeof stored === 'object' && 'volatility' in stored) return { atr: stored.volatility, adr: stored.volatility, ...stored };
    return stored;
  },
  z.object(Object.fromEntries(PLAN_FIGURES.map((figure) => [figure, z.boolean().catch(true)])) as Record<PlanFigure, z.ZodCatch<z.ZodBoolean>>),
);

const MAGNET_MODES = ['normal', 'weak_magnet', 'strong_magnet'] as const;
export type MagnetMode = (typeof MAGNET_MODES)[number];

const DrawingPrefs = z.object({
  magnet: z.enum(MAGNET_MODES),
  // The mode the magnet button turns back on.
  lastMagnet: z.enum(MAGNET_MODES),
  locked: z.boolean(),
  hidden: z.boolean(),
  // The tool each family of the left bar shows, the last one used.
  recent: z.record(z.string(), z.enum(DRAWING_TOOLS)),
  // The Fibonacci tools' levels and look, shared by every drawing of each tool; absent before they were settable.
  fib: FibSettings.catch(DEFAULT_FIB),
  // The look a new drawing takes, by tool, as saved from a drawing's settings (« Enregistrer par défaut »); read with its
  // family's reader, a look that no longer fits falls back on the family's below.
  defaults: z.record(z.string(), z.unknown()).catch({}),
  // The family's look for a tool with no default of its own: the last validated in its settings, from before the
  // defaults by tool.
  elliott: ElliottLook.catch(DEFAULT_ELLIOTT),
  rect: RectStyle.catch(DEFAULT_RECT),
  line: LineStyle.catch(DEFAULT_LINE),
  vwap: VwapStyle.catch(DEFAULT_VWAP),
  // The tools' settings saved under a name; absent before they could be.
  templates: ToolTemplates,
  // The trade tool's figures shown on its box; absent before they could be hidden.
  planInfo: PlanInfoPrefs.catch(ALL_PLAN_INFO),
  // The trade tool on the chart, shown at the trader's choice: the ticket's prices stand without it.
  planShown: z.boolean().catch(false),
  // The orders bought and sold on the stock, marked on its chart; absent before they could be hidden.
  fillsShown: z.boolean().catch(true),
});
export type DrawingPrefs = z.infer<typeof DrawingPrefs>;

const DEFAULT_DRAWING: DrawingPrefs = { magnet: 'normal', lastMagnet: 'weak_magnet', locked: false, hidden: false, recent: {}, fib: DEFAULT_FIB, defaults: {}, elliott: DEFAULT_ELLIOTT, rect: DEFAULT_RECT, line: DEFAULT_LINE, vwap: DEFAULT_VWAP, templates: [], planInfo: ALL_PLAN_INFO, planShown: false, fillsShown: true };

// A set of indicators saved under a name, applied again in one click; favourites come first.
const IndicatorTemplate = z.object({
  id: z.string(),
  name: z.string().trim().min(1).max(40),
  favorite: z.boolean(),
  indicators: z.array(IndicatorSetting.nullable().catch(null)),
  version: z.number().optional(),
});
export type IndicatorTemplate = { id: string; name: string; favorite: boolean; indicators: IndicatorSetting[]; version?: number };

// Typed apart from the stored shape, which falls back on them field by field.
const DEFAULTS = {
  period: '15m' as Period,
  favoritePeriods: DEFAULT_FAVORITE_PERIODS,
  candleStyle: 'candle_solid' as CandleStyle,
  priceScale: 'normal' as PriceScale,
  session: 'regular' as ChartSession,
  indicators: [defaultSetting('MA'), defaultSetting('VOLB')] as IndicatorSetting[],
  templates: [] as IndicatorTemplate[],
  indicatorDefaults: {} as Record<string, IndicatorSetting>,
  drawing: DEFAULT_DRAWING,
  version: VERSION,
};

// Each field falls back on its own default: a setting stored by an older version, or damaged, never costs the others.
const ChartPrefs = z.object({
  period: Period.catch(DEFAULTS.period),
  favoritePeriods: z.array(Period).catch(DEFAULTS.favoritePeriods),
  candleStyle: z.enum(CANDLE_STYLE_KEYS).catch(DEFAULTS.candleStyle),
  priceScale: z.enum(PRICE_SCALE_KEYS).catch(DEFAULTS.priceScale),
  // The hours the chart shows; absent before it could show the extended ones.
  session: ChartSession.catch(DEFAULTS.session),
  indicators: z.array(IndicatorSetting.nullable().catch(null)).catch([]),
  templates: z.array(IndicatorTemplate.nullable().catch(null)).catch([]),
  // The settings an indicator takes when added, by name, as saved from its settings (« Enregistrer par défaut »);
  // absent before they could be.
  indicatorDefaults: z.record(z.string(), IndicatorSetting.nullable().catch(null)).catch({}),
  drawing: DrawingPrefs.catch(DEFAULTS.drawing),
  // 2: solid candles became the default; the hollow ones stored before were the old default, not a choice.
  // From 3 on, each version changed the indicators' default colours: chart-prefs-migrations.ts lists them.
  version: z.number().optional(),
});
type StoredPrefs = z.infer<typeof ChartPrefs>;
export type ChartPrefs = Omit<StoredPrefs, 'indicators' | 'templates' | 'indicatorDefaults' | 'version'> & {
  indicators: IndicatorSetting[];
  indicatorDefaults: Record<string, IndicatorSetting>;
  templates: IndicatorTemplate[];
  version: number;
};


// A name already taken, whatever its case, replaces that template's indicators and keeps its favourite.
export function withTemplateSaved(prefs: ChartPrefs, name: string, id: string): ChartPrefs {
  const taken = prefs.templates.find((t) => t.name.toLocaleLowerCase(locale()) === name.toLocaleLowerCase(locale()));
  const templates = taken
    ? prefs.templates.map((t) => (t === taken ? { ...t, indicators: prefs.indicators, version: VERSION } : t))
    : [...prefs.templates, { id, name, favorite: false, indicators: prefs.indicators, version: VERSION }];
  return { ...prefs, templates };
}

// The stored shape, this version's or an older one's, as the chart reads it; what is not one is the defaults.
export function parseChartPrefs(stored: unknown): ChartPrefs {
  if (stored === null || stored === undefined) return DEFAULTS;
  const parsed = ChartPrefs.safeParse(stored);
  if (!parsed.success) return DEFAULTS;
  // One setting per indicator, the first kept.
  const unique = (stored: readonly (IndicatorSetting | null)[]) => {
    const kept = stored.filter((s): s is IndicatorSetting => s !== null);
    return kept.filter((s, i) => kept.findIndex((o) => o.name === s.name) === i);
  };
  const indicators = unique(parsed.data.indicators);
  const version = parsed.data.version ?? 1;
  const candleStyle = version < 2 && parsed.data.candleStyle === 'candle_up_stroke' ? 'candle_solid' : parsed.data.candleStyle;
  const templates = parsed.data.templates
    .filter((t): t is NonNullable<typeof t> => t !== null)
    // A template keeps the version it was saved under; one saved before templates had theirs goes through every change.
    .map((t) => ({ ...t, version: VERSION, indicators: unique(t.indicators).map((s) => sanitize(migrateIndicator(s, t.version ?? 1))) }));
  const current = (s: IndicatorSetting) => sanitize(migrateIndicator(s, version));
  // A default kept under its own indicator's name only.
  const indicatorDefaults = Object.fromEntries(Object.entries(parsed.data.indicatorDefaults).flatMap(([name, s]) => (s && s.name === name ? [[name, current(s)]] : [])));
  return { ...parsed.data, candleStyle, version: VERSION, indicators: indicators.map(current), templates, indicatorDefaults };
}

export function loadChartPrefs(): ChartPrefs {
  try {
    return parseChartPrefs(JSON.parse(localStorage.getItem(CHART_STORAGE_KEY) ?? 'null'));
  } catch {
    return DEFAULTS;
  }
}

// Kept by the engine, the same from every browser; this browser's copy for the first paint.
export function useChartPrefs() {
  return useRemotePrefs<ChartPrefs>('chart', CHART_STORAGE_KEY, loadChartPrefs, parseChartPrefs);
}
