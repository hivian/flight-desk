import { useEffect, useEffectEvent, useRef } from 'react';
import {
  utils,
  type Chart as KChart,
  type DeepPartial,
  type IndicatorCreate,
  type IndicatorDrawParams,
  type IndicatorStyle,
  type IndicatorTooltipData,
  type TooltipFeatureStyle,
  type Coordinate,
  type Point,
} from 'klinecharts';
import { NO_VALUE, formatNumberText } from '../format.ts';
import type { Tokens } from '../tokens.ts';
import { DEFAULT_BENCHMARK, entryOf, isIndicatorName, ownsPane, paneControls, paramsText, resolveColor, type IndicatorName, type IndicatorSetting, type PaneControls } from './indicator-catalog.ts';
import { drawLevels, HLC_BAND } from './custom-indicators.ts';
import { fundamentalsFailure } from './fundamentals.ts';
import { hitsVolumeProfile } from './volume-profile.ts';
import { CANDLE_PANE } from './theme.ts';
import { ACCOUNT_LINES_GROUP } from './use-account-lines.ts';
import type { VolumeBar } from '../../../shared/volume-classes.ts';
import { VOLUME_BARS_CANDLES, volumeBarsLegend } from './volume-bars.ts';
import type { Period } from '../../../shared/schemas.ts';
import { hiddenText, type IndicatorExtend } from './indicator-extend.ts';
import { lineDash } from './drawing-look.ts';

export type LegendAction = 'collapse' | 'up' | 'down' | 'visibility' | 'settings' | 'remove';

const FEATURE_CLICK = 'onIndicatorTooltipFeatureClick';
const ICON_SIZE = 12;
// Two clicks on a legend button this close are the button twice, not a double click on the pane.
const DOUBLE_CLICK_MS = 500;
// How close to a line a double click has to land, in pixels.
const LINE_HIT_PX = 6;
// Whether a point of the candle pane, by its y, lies on one of the account's lines (the position, an order, a preview).
const onAccountLine = (chart: KChart, y: number) =>
  chart.getOverlays({ groupId: ACCOUNT_LINES_GROUP }).some((overlay) => {
    const value = overlay.points[0]?.value;
    if (value === undefined) return false;
    const [at] = chart.convertToPixel([{ value }], { paneId: CANDLE_PANE }) as Partial<Coordinate>[];
    return at?.y !== undefined && Math.abs(at.y - y) <= LINE_HIT_PX;
  });
// 12 px icons, strokes only.
const EYE = 'M1 6C3 2.5 9 2.5 11 6C9 9.5 3 9.5 1 6Z M5 6C5 4.8 7 4.8 7 6C7 7.2 5 7.2 5 6Z';
type LegendState = { visible: boolean; collapsed: boolean };
const ICONS: Record<LegendAction, (state: LegendState) => string> = {
  // Folded: the chevron points up, to unfold.
  collapse: ({ collapsed }) => (collapsed ? 'M2.5 7.5L6 4L9.5 7.5' : 'M2.5 4.5L6 8L9.5 4.5'),
  up: () => 'M6 10.5V1.5 M2.5 5L6 1.5L9.5 5',
  down: () => 'M6 1.5V10.5 M2.5 7L6 10.5L9.5 7',
  visibility: ({ visible }) => (visible ? EYE : `${EYE} M2 11L10 1`),
  settings: () => 'M1 3.5H11 M1 8.5H11 M4 1.5V5.5 M8 6.5V10.5',
  remove: () => 'M2.5 2.5L9.5 9.5 M9.5 2.5L2.5 9.5',
};
export const legendIcon = (action: LegendAction, state: LegendState = { visible: true, collapsed: false }) => ICONS[action](state);
const LEGEND_ACTIONS = Object.keys(ICONS) as LegendAction[];
const isLegendAction = (id: string): id is LegendAction => id in ICONS;

// The pane the cursor was last over. Hovering a legend button takes the crosshair away from the pane, which would
// hide the buttons, bring the crosshair back, show them again: the legend flickered. The buttons stay with the last pane.
const lastHovered = new WeakMap<KChart, string>();
const hoveredPane = (chart: KChart, paneId: string | undefined) => {
  if (paneId) lastHovered.set(chart, paneId);
  return paneId ?? lastHovered.get(chart);
};

const paneOf = (name: IndicatorName) => (entryOf(name).pane === 'price' ? CANDLE_PANE : `pane_${name.toLowerCase()}`);
// The panes the indicators take under the price, one each.
export const indicatorPanes = (settings: readonly { name: IndicatorName }[]) => [...new Set(settings.map((s) => paneOf(s.name)).filter((pane) => pane !== CANDLE_PANE))];
// Each pane under the price takes a share of the chart's height, together half of it at most, as on TradingView.
const PANE_SHARE = 0.22;
const PANES_SHARE = 0.5;
const PANE_MIN_HEIGHT = 60;
const paneHeight = (chartHeight: number, panes: number) =>
  Math.max(PANE_MIN_HEIGHT, Math.round(chartHeight * Math.min(PANE_SHARE, PANES_SHARE / panes)));
// On a phone the candles keep half of the screen, and the panes share what is left: each the height of a finger
// at least, for its button. A double tap gives one of them the whole screen.
function phonePaneHeight(chart: KChart, chartHeight: number, panes: number) {
  const all = chart.getPaneOptions();
  const folded = (Array.isArray(all) ? all : []).filter((pane) => pane.state === 'minimize').reduce((sum, pane) => sum + (pane.minHeight ?? 0), 0);
  const axis = chart.getSize('x_axis_pane')?.height ?? 0;
  const left = chartHeight - axis - folded - panes * chart.getStyles().separator.size - window.innerHeight / 2;
  return Math.max(FINGER_BOX, Math.min(paneHeight(chartHeight, panes), Math.floor(left / panes)));
}
// The panes the heights were last shared between, and the chart's height then: a pane added or removed shares them
// again; the chart grown or shrunk scales each pane by the same ratio, so a pane dragged to a size keeps its share.
const lastShared = new WeakMap<KChart, { members: string; chartHeight: number }>();

// A chart made while hidden (the theme changed from the settings) has no height yet: it shares them once shown.
function shareHeights(chart: KChart, panes: readonly IndicatorName[], phone: boolean) {
  const members = [...panes].sort().join();
  const chartHeight = chart.getDom()?.clientHeight ?? 0;
  if (chartHeight === 0) return;
  const last = lastShared.get(chart);
  if (last?.members === members && last.chartHeight === chartHeight) return;
  lastShared.set(chart, { members, chartHeight });
  if (last?.members === members && !phone) {
    // The same panes on a chart of another height: each keeps its share of it, never under the floor.
    const ratio = chartHeight / last.chartHeight;
    for (const name of panes) {
      const current = chart.getSize(paneOf(name))?.height;
      if (current) chart.setPaneOptions({ id: paneOf(name), height: Math.max(PANE_MIN_HEIGHT, Math.round(current * ratio)) });
    }
    return;
  }
  if (panes.length === 0) return;
  const height = phone ? phonePaneHeight(chart, chartHeight, panes.length) : paneHeight(chartHeight, panes.length);
  for (const name of panes) chart.setPaneOptions({ id: paneOf(name), height });
}
// What stands at a height of the chart: an indicator in its own pane, the candles, or nothing to open (the time axis,
// an order's line, whose double click edits it).
export function paneAt(chart: KChart, settings: readonly IndicatorSetting[], y: number): IndicatorName | 'candles' | null {
  const inside = (paneId: string) => {
    const pane = chart.getSize(paneId);
    return pane !== null && y >= pane.top && y <= pane.top + pane.height;
  };
  const own = settings.find((setting) => ownsPane(setting) && inside(paneOf(setting.name)));
  if (own) return own.name;
  return inside(CANDLE_PANE) && !onAccountLine(chart, y - (chart.getSize(CANDLE_PANE)?.top ?? 0)) ? 'candles' : null;
}
const companionId = (name: IndicatorName) => `${name}:companion`;

// The room round a glyph, inside its hover box. klinecharts draws a path feature's box at its origin with `size` alone,
// and the glyph `padding` further in: with a padding the box sits up and left of the glyph. So no padding: the box is
// `size` wide, and the glyph is moved into it by shifting its coordinates (the icons use M, L, H, V, C and Z, numbers
// only, so every number is a coordinate to shift).
const ICON_INSET = 3;
const placed = (path: string, scale: number, inset: number) => path.replace(/-?\d+(?:\.\d+)?/g, (n) => String(Number(n) * scale + inset));

// On a phone, one button to an indicator, the height of a finger and always there: its window does the rest.
const FINGER_BOX = 44;
const FINGER_GLYPH = 20;
// More settings than this after a name push its figures to a second row on a phone: its window has them.
const PHONE_PARAMS = 3;
const FINGER_ROW = 36;
// klinecharts' own room over and under a legend's row.
const MOUSE_MARGIN = 4;
export const legendMargins = (phone: boolean, size: number) => {
  const margin = phone ? (FINGER_ROW - size) / 2 : MOUSE_MARGIN;
  return { marginTop: margin, marginBottom: margin };
};
const fingerButton = (t: Tokens): TooltipFeatureStyle => ({
  ...feature('settings', { visible: true, collapsed: false }, t),
  content: { path: placed(ICONS.settings({ visible: true, collapsed: false }), FINGER_GLYPH / ICON_SIZE, (FINGER_BOX - FINGER_GLYPH) / 2), style: 'stroke', lineWidth: 1.75 },
  size: FINGER_BOX,
  color: t.ink,
  activeBackgroundColor: 'transparent',
  marginLeft: -6,
  marginTop: (FINGER_ROW - FINGER_BOX) / 2,
  marginBottom: (FINGER_ROW - FINGER_BOX) / 2,
});

function feature(action: LegendAction, state: LegendState, t: Tokens): TooltipFeatureStyle {
  return {
    id: action,
    position: 'middle',
    type: 'path',
    content: { path: placed(ICONS[action](state), 1, ICON_INSET), style: 'stroke', lineWidth: 1.25 },
    size: ICON_SIZE + 2 * ICON_INSET,
    color: t['ink-2'],
    activeColor: t.ink,
    backgroundColor: 'transparent',
    activeBackgroundColor: t.raised,
    borderRadius: 2,
    paddingLeft: 0,
    paddingTop: 0,
    paddingRight: 0,
    paddingBottom: 0,
    marginLeft: 2,
    marginTop: -2,
    marginRight: 0,
    marginBottom: 0,
  };
}

// `controls` null, a phone: its one button.
const featuresFor = (pane: string, hovered: string | undefined, setting: IndicatorSetting, controls: PaneControls | null, t: Tokens) => {
  if (!controls) return [fingerButton(t)];
  const state = { visible: setting.visible, collapsed: setting.collapsed ?? false };
  return pane === hovered
    ? LEGEND_ACTIONS.filter((action) => (action === 'collapse' || action === 'up' || action === 'down' ? controls[action] : true)).map((action) =>
        feature(action, state, t),
      )
    : [];
};

const CLEAR = 'transparent';
// A folded pane draws nothing but its legend: its lines, bars and dots turn transparent, still computed for the values.
const folded = (colors: readonly unknown[], tooltip: DeepPartial<IndicatorStyle>['tooltip']): DeepPartial<IndicatorStyle> => ({
  lines: colors.map(() => ({ color: CLEAR })),
  bars: [{ upColor: CLEAR, downColor: CLEAR, noChangeColor: CLEAR }],
  circles: [{ upColor: CLEAR, downColor: CLEAR, noChangeColor: CLEAR }],
  tooltip,
});

function stylesOf({ name, colors, width, visible, hiddenLines, dashes, collapsed }: IndicatorSetting, t: Tokens): DeepPartial<IndicatorStyle> {
  const tooltip = { title: { color: visible ? t['ink-2'] : t.muted } };
  if (collapsed) return folded(colors, tooltip);
  if (entryOf(name).dots) {
    const dot = resolveColor(t, colors[0]);
    return { circles: [{ upColor: dot, downColor: dot, noChangeColor: dot }], tooltip };
  }
  const lines = colors.map((color, i) => ({ color: hiddenLines?.includes(i) ? 'transparent' : resolveColor(t, color), size: width, ...lineDash(dashes?.[i]) }));
  // A histogram (MACD, EWO) in the inks of its sign, not the volume bars' greys: its sign is what it says.
  if (entryOf(name).signBars) return { lines, bars: [{ upColor: t['good-ink'], downColor: t['critical-ink'], noChangeColor: t.muted }], tooltip };
  return { lines, tooltip };
}

type TooltipParams = Parameters<NonNullable<IndicatorCreate['createTooltipDataSource']>>[0];

// The legend reads lighter than TradingView's: name and settings, the actions only while the cursor is over the pane;
// the volume bars alone say their bar's class and ratio, and a fundamental the engine could not give says why.
function legendOf(setting: IndicatorSetting, moves: PaneControls | null, t: Tokens, symbol: string) {
  const params = !moves && setting.params.length > PHONE_PARAMS ? '' : paramsText(setting);
  return ({ chart, indicator, crosshair }: TooltipParams): IndicatorTooltipData => {
    const hovered = hoveredPane(chart, crosshair.paneId);
    const result = indicator.result as Record<string, unknown>[];
    const values = result[crosshair.dataIndex ?? result.length - 1] ?? {};
    const format = (value: unknown) => {
      if (typeof value !== 'number' || !Number.isFinite(value)) return NO_VALUE;
      return formatNumberText(indicator.shouldFormatBigNumber ? utils.formatBigNumber(value.toFixed(0)) : value.toFixed(indicator.precision));
    };
    if (entryOf(setting.name).legend === 'volume-bars') {
      const bar = values as Partial<VolumeBar>;
      const legends = volumeBarsLegend(bar.kind ? (bar as VolumeBar) : undefined, format(bar.volume), t, setting.colors.map((c) => resolveColor(t, c)));
      // A phone's row holds the bar's class alone, behind its colour: the volume is on the axis.
      const [volume, kind] = legends;
      const shown = moves || !volume || !kind ? legends : [{ title: volume.title, value: kind.value }];
      return { name: entryOf(setting.name).short, calcParamsText: params ? ` ${params}` : '', legends: shown, features: featuresFor(indicator.paneId, hovered, setting, moves, t) };
    }
    const failure = entryOf(setting.name).category === 'fundamentals' ? fundamentalsFailure(symbol) : null;
    // No value of the lines: the chart shows them, the figures would only crowd the legend.
    return {
      name: entryOf(setting.name).short,
      calcParamsText: params ? ` ${params}` : '',
      legends: failure ? [{ title: '', value: { text: failure, color: t['critical-ink'] } }] : [],
      features: featuresFor(indicator.paneId, hovered, setting, moves, t),
    };
  };
}

const extendOf = (setting: IndicatorSetting, t: Tokens, symbol: string, period: Period): IndicatorExtend => ({
  symbol,
  period,
  hidden: hiddenText(setting.hiddenLines ?? []),
  collapsed: setting.collapsed ?? false,
  ...(entryOf(setting.name).benchmark ? { benchmark: setting.benchmark ?? DEFAULT_BENCHMARK } : {}),
  colors: setting.colors.map((color) => resolveColor(t, color)),
  levels: setting.levels?.map((level) => ({ ...level, color: resolveColor(t, level.color) })),
});

export const createOf = (setting: IndicatorSetting, moves: PaneControls | null, t: Tokens, symbol: string, period: Period): IndicatorCreate & { id: string } => ({
  name: setting.name,
  extendData: extendOf(setting, t, symbol, period),
  id: setting.name,
  paneId: paneOf(setting.name),
  calcParams: setting.params,
  visible: setting.visible,
  ...(entryOf(setting.name).precision !== undefined ? { precision: entryOf(setting.name).precision } : {}),
  ...(entryOf(setting.name).bigNumbers ? { shouldFormatBigNumber: true } : {}),
  styles: stylesOf(setting, t),
  createTooltipDataSource: legendOf(setting, moves, t, symbol),
  // klinecharts' own oscillators take the RSI's levels and zone; the RSI, rewritten, draws them itself.
  ...(entryOf(setting.name).levels && !entryOf(setting.name).ownLevels
    ? { draw: (params: IndicatorDrawParams<unknown, unknown, unknown>) => drawLevels(params, { levels: [], color: t['ink-2'] }) }
    : {}),
});

export function useIndicators(
  chart: KChart | null,
  tokens: Tokens | null,
  settings: readonly IndicatorSetting[],
  symbol: string,
  period: Period,
  phone: boolean,
  // The one with the whole chart to itself, the candles' pane out of the way.
  alone: IndicatorName | null,
  onAction: (name: IndicatorName, action: LegendAction) => void,
) {
  const act = useEffectEvent(onAction);
  const lastButton = useRef(0);
  const paneNames = settings.filter(ownsPane).map((s) => s.name).join();
  const unfolded = settings.filter((s) => ownsPane(s) && !s.collapsed).map((s) => s.name).join();
  const priceNames = settings.filter((s) => !ownsPane(s)).map((s) => s.name).join();

  useEffect(() => {
    if (!chart || !tokens) return;
    // The volume bars also paint the exceptional candles, through a companion drawn on the price pane.
    const companions = settings.filter((s) => entryOf(s.name).companion === 'candles' && s.visible);
    const wanted = new Set<string>([...settings.map((s) => s.name), ...companions.map((s) => companionId(s.name))]);
    for (const indicator of chart.getIndicators()) {
      if (!wanted.has(indicator.id) && indicator.id !== HLC_BAND) chart.removeIndicator({ id: indicator.id });
    }
    const upsert = (create: IndicatorCreate & { id: string }) => {
      if (chart.getIndicators({ id: create.id }).length === 0) chart.createIndicator(create, true);
      else chart.overrideIndicator(create);
    };
    const panes = settings.filter(ownsPane);
    for (const setting of settings) {
      upsert(createOf(setting, phone ? null : paneControls(settings, setting.name), tokens, symbol, period));
    }
    // The candles' pane keeps order 0; the others follow the list.
    let reordered = false;
    panes.forEach((setting, index) => {
      const id = paneOf(setting.name);
      const options = chart.getPaneOptions(id);
      if (options && !Array.isArray(options) && options.order !== index + 1) {
        chart.setPaneOptions({ id, order: index + 1 });
        reordered = true;
      }
    });
    // klinecharts 10.1 keeps the crosshair on the pane that sat there before the reorder until a full layout.
    if (reordered) chart.resize();
    // A folded pane keeps only its legend's line; the unfolded ones share the height.
    for (const setting of panes) {
      const id = paneOf(setting.name);
      const options = chart.getPaneOptions(id);
      const state = setting.name === alone ? 'maximize' : setting.collapsed ? 'minimize' : 'normal';
      if (options && !Array.isArray(options) && options.state !== state) chart.setPaneOptions({ id, state });
    }
    shareHeights(chart, panes.filter((s) => !s.collapsed).map((s) => s.name), phone);
    for (const setting of companions) {
      upsert({
        name: VOLUME_BARS_CANDLES,
        id: companionId(setting.name),
        paneId: CANDLE_PANE,
        calcParams: setting.params,
        extendData: extendOf(setting, tokens, symbol, period),
      });
    }
  }, [chart, tokens, settings, symbol, period, phone, alone]);

  useEffect(() => {
    const root = chart?.getDom();
    if (!chart || !root) return;
    const observer = new ResizeObserver(() => shareHeights(chart, unfolded ? (unfolded.split(',') as IndicatorName[]) : [], phone));
    observer.observe(root);
    return () => observer.disconnect();
  }, [chart, unfolded, phone]);

  useEffect(() => {
    const root = chart?.getDom();
    if (!chart || !root) return;
    const forget = () => lastHovered.delete(chart);
    root.addEventListener('mouseleave', forget);
    return () => root.removeEventListener('mouseleave', forget);
  }, [chart]);

  // A double click opens an indicator's settings, as on TradingView: anywhere in its own pane, or on one of its lines on
  // the price pane, which several indicators share. Not two clicks on a legend button: the button acted twice, and the
  // first may have laid the panes out again under the second. A phone has its button for that, and `useDoubleTap`.
  useEffect(() => {
    const root = chart?.getDom();
    if (!chart || !root || phone) return;
    const owners = (list: string) => (list ? (list.split(',') as IndicatorName[]) : []);
    const onDoubleClick = (event: MouseEvent) => {
      const box = root.getBoundingClientRect();
      const x = event.clientX - box.left;
      const y = event.clientY - box.top;
      const inPane = (paneId: string) => {
        const pane = chart.getSize(paneId);
        return pane !== null && y >= pane.top && y <= pane.top + pane.height;
      };
      if (performance.now() - lastButton.current < DOUBLE_CLICK_MS) return;
      const own = owners(paneNames).find((name) => inPane(paneOf(name)));
      if (own) return act(own, 'settings');
      const candles = chart.getSize(CANDLE_PANE);
      if (!candles || !inPane(CANDLE_PANE)) return;
      // A double click on an order's line edits the order and nothing else: an indicator passing under it keeps its
      // settings closed.
      if (onAccountLine(chart, y - candles.top)) return;
      const [point] = chart.convertFromPixel([{ x, y: y - candles.top }], { paneId: CANDLE_PANE }) as Partial<Point>[];
      const dataIndex = point?.dataIndex;
      const price = point?.value;
      if (dataIndex === undefined) return;
      const hit = owners(priceNames).find((name) => {
        const indicator = chart.getIndicators({ id: name })[0];
        if (indicator && entryOf(name).hitTest === 'volume-profile') return price !== undefined && hitsVolumeProfile(chart, indicator, x, price, chart.getSize(CANDLE_PANE, 'main')?.width ?? 0);
        const values = (indicator?.result[dataIndex] ?? {}) as Record<string, unknown>;
        return Object.values(values).some((value) => {
          if (typeof value !== 'number') return false;
          const [at] = chart.convertToPixel([{ dataIndex, value }], { paneId: CANDLE_PANE }) as Partial<Coordinate>[];
          return at?.y !== undefined && Math.abs(at.y - (y - candles.top)) <= LINE_HIT_PX;
        });
      });
      if (hit) act(hit, 'settings');
    };
    root.addEventListener('dblclick', onDoubleClick);
    return () => root.removeEventListener('dblclick', onDoubleClick);
  }, [chart, paneNames, priceNames, phone]);

  useEffect(() => {
    if (!chart) return;
    const onFeatureClick = (data?: unknown) => {
      const { indicator, feature: clicked } = (data ?? {}) as { indicator?: { id: string }; feature?: { id: string } };
      if (!indicator || !clicked || !isIndicatorName(indicator.id) || !isLegendAction(clicked.id)) return;
      lastButton.current = performance.now();
      act(indicator.id, clicked.id);
    };
    chart.subscribeAction(FEATURE_CLICK, onFeatureClick);
    return () => chart.unsubscribeAction(FEATURE_CLICK, onFeatureClick);
  }, [chart]);
}
