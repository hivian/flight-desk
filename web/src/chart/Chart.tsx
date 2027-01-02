import { type ReactNode, type RefObject, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import type { Crosshair } from 'klinecharts';
import { snapToTick, tickDecimals, tickRule, type Plan, type Sizing } from '../../../shared/risk.ts';
import { CLOSE_UNIT_COPY, MODE_COPY, SIDE_COPY } from '../../../shared/copy.ts';
import { DATE_TIME, formatFixed, formatPrice, formatQty } from '../format.ts';
import { accountChoice, CloseUnit, cryptoTicker, DEFAULT_CURRENCY, type Account, type ChartSession, type Company, type Instrument, type Period, type PriceAlert, type Quote, type Side, type OrderType, type Drawing, type DrawingDash, hasExtendedHours } from '../../../shared/schemas.ts';
import { kPeriodOf } from './bar-feed.ts';
import { FullScreenButton, RESET_ICON, ToolRail } from './ToolRail.tsx';
import { useOrderActions } from './use-order-actions.ts';
import { useAccountLines } from './use-account-lines.ts';
import { AXIS_TAGS_OVERLAY, type AxisTagsData } from './axis-tags.ts';
import { useSessionLine } from './use-session-line.ts';
import { useCompanyEvents } from './use-company-events.ts';
import { useTradeFills } from './use-trade-fills.ts';
import type { OrderPreview, PreviewLeg } from './account-lines.ts';
import { isEditable, useDeleteKey } from './use-delete-key.ts';
import { useClipboardKeys } from './use-clipboard-keys.ts';
import { useDrawings } from './use-drawings.ts';
import { Dialog, toolClass } from '../ui.tsx';
import type { CandleStyle, DrawingPrefs, PriceScale } from './chart-prefs.ts';
import type { IndicatorName, IndicatorSetting } from './indicator-catalog.ts';
import { useDoubleTap } from './use-double-tap.ts';
import { indicatorPanes, legendMargins, paneAt, useIndicators, type LegendAction } from './use-indicators.ts';
import { useKlineChart } from './use-kline-chart.ts';
import { PLAN_ID, usePlanOverlay } from './use-plan-overlay.ts';
import type { TradeTool } from '../ticket/use-plan.ts';
import { priceAt, resetView, setPriceScale, showOrder, visiblePrices, type Span } from './price-axis.ts';
import { chartSnapshot, snapshotName, type Snapshot } from './snapshot.ts';
import { barTimeZone, CANDLE_PANE, chartOptions, LEGEND_TOP, priceAxisWidth } from './theme.ts';
import { CandleReading } from './CandleReading.tsx';
import { HLC_BAND } from './custom-indicators.ts';
import { sideOptions } from '../ticket/TicketSections.tsx';
import { ElliottSettings } from './ElliottSettings.tsx';
import type { ElliottLook } from './elliott.ts';
import type { LineLook, RectLook, VwapLook } from './rect.ts';
import { LineSettings } from './LineSettings.tsx';
import { VwapSettings } from './VwapSettings.tsx';
import { RectSettings } from './RectSettings.tsx';
import { useRestyle } from './use-restyle.ts';
import { FibSettings } from './FibSettings.tsx';
import { PlanSettings } from './PlanSettings.tsx';
import { AlertEdit } from './AlertEdit.tsx';
import type { AlertSettings } from '../use-price-alerts.ts';
import { OrderEdit } from './OrderEdit.tsx';
import { MergeOrdersDialog, type Merge } from './MergeOrdersDialog.tsx';
import { CancelOrderDialog } from '../ticket/CancelOrderDialog.tsx';
import { standInNote } from '../ticket/OrderRecap.tsx';
import type { FibKind } from './fib.ts';
import { t } from '../../../shared/text.ts';

// The axis tags first on their axis: a drawing's own price, shown while it is held, prints over them.
const AXIS_TAGS_LAYER = Number.MIN_SAFE_INTEGER;

// Buy in the gains' green, sell in the losses' red.
const SIDE_LOOK: Record<Side, string> = {
  LONG: 'bg-good text-on-fill hover:brightness-110',
  SHORT: 'bg-critical text-on-critical hover:brightness-110',
};

type Props = {
  instrument: Instrument;
  period: Period;
  // The hours shown: the regular session, or the extended one.
  session: ChartSession;
  // The trade tool on this stock's chart, none when it has none.
  plan: Plan | null;
  sizing: Sizing | null;
  // The plan's order type: at the market, the box measures from the last price, as the ticket and the engine do.
  planOrderType: OrderType;
  indicators: readonly IndicatorSetting[];
  // The chart alone on the whole screen, and back; or one indicator, `alone`. onFull: undefined while the screen must keep
  // what it says over the chart.
  full: boolean;
  alone: IndicatorName | null;
  onFull: ((full: boolean | IndicatorName) => void) | undefined;
  candleStyle: CandleStyle;
  onCandleStyle: (style: CandleStyle) => void;
  priceScale: PriceScale;
  // The scale switched from the chart's corner or Alt+L, as on TradingView; the style menu keeps it too.
  onPriceScale: (scale: PriceScale) => void;
  // On a phone, what stands under the chart instead of over it: its tools, then Hermes between the buy and the sell.
  // `bare`: neither, the order's window in their place.
  phone: { tools: ReactNode; hermes: ReactNode; bare: boolean } | null;
  drawingPrefs: DrawingPrefs;
  onDrawingPrefs: (prefs: DrawingPrefs) => void;
  account: Account | null;
  lastPrice: number | null;
  // The stock's last trade, with its session: drawn as a line when it lies outside the bars shown.
  quote: Quote | null;
  // The stock's profile and events: its reports, ex-dividends and splits marked at the foot of the candles.
  company: Company | null;
  orderDrafts: Readonly<Record<string, number>>;
  // A price dragged to, not sent yet; null puts the order's back.
  onOrderDrag: (orderId: string, price: number | null) => void;
  // The order alone being written: its line on the chart, dragged to set its price.
  orderPreviews: readonly OrderPreview[];
  onPreviewDrag: (leg: PreviewLeg, price: number) => void;
  locked: boolean;
  onPlanChange: (plan: Plan) => void;
  // Taken before the plan changes: the tool as it is now, and what puts back its levels alone (with the size it had, when
  // set in the settings as they closed on the tool given), or the whole order, its type and size too.
  planUndo: () => { tool: TradeTool | null; levels: (closed?: TradeTool | null) => unknown; whole: () => unknown };
  // The trade tool posed or turned to a side; null takes it off, undoable by itself.
  onPlan: (side: Side | null) => void;
  // The buy and sell buttons: the order of a side, in the ticket.
  onOrder: (side: Side) => void;
  // What puts an action on the chart back, for Cmd+Z.
  onUndoable: (undo: () => unknown) => void;
  // The risk that sizes the plan, changed from its settings.
  onRiskPctChange: (riskPct: number) => void;
  onSharesChange: (shares: number) => void;
  visiblePricesRef: RefObject<() => Span | null>;
  // Filled by the chart: its image, for the top bar's camera.
  snapshotRef: RefObject<Snapshot | null>;
  // What an analysis needs from the chart: the bars on screen, its drawings asked again or taken off.
  analysisRef: RefObject<AnalysisBridge | null>;
  // The stock's drawings as they stand, for the object tree.
  onDrawings: (drawings: readonly Drawing[]) => void;
  // Hermes' drawings of the analyses not on the chart: kept, not shown.
  hiddenDrawingIds: readonly string[];
  // Alt+S: the image taken and shown, as the camera does.
  onSnapshot: () => void;
  onIndicatorAction: (name: IndicatorName, action: LegendAction) => void;
  // The chart's context menu: every indicator off at once.
  onIndicatorsClear: () => void;
  // The price alerts waiting, every stock's; one posed from the chart's menu (on a touch, or on the close of the
  // chart's unit), moved or removed on its line.
  alerts: readonly PriceAlert[];
  onAlertAdd: (price: number, closeUnit: CloseUnit | null) => void;
  // Its line dragged (no settings given: they stay), or its window saved.
  onAlertChange: (alertId: string, price: number, settings?: AlertSettings) => void;
  onAlertRemove: (alertId: string) => void;
  onLastPrice: (symbol: string, price: number) => void;
};

// A right click on the chart: a price alert at the price clicked, on a touch or on the close of the chart's unit when an
// alert may wait for one, then the two sweeps a trader asks for when a chart is cluttered, each undoable or redoable in
// its own way (the indicators come back from the menu or a template, the drawings with ⌘Z).
type MenuAt = { x: number; y: number; alertPrice: string | null };
function ContextMenu({ at, closeUnit, indicators, onAddAlert, onClearIndicators, onClearDrawings, onClose }: { at: MenuAt; closeUnit: CloseUnit | null; indicators: number; onAddAlert: (closeUnit: CloseUnit | null) => void; onClearIndicators: () => void; onClearDrawings: () => void; onClose: () => void }) {
  const item = 'flex w-full items-baseline justify-between gap-4 rounded-control px-2 py-1.5 text-left text-ink-2 hover:bg-raised hover:text-ink disabled:opacity-40 disabled:hover:bg-transparent';
  const close = useEffectEvent(onClose);
  // Escape closes it wherever the focus is: its first item may be disabled, and take none. Taken, it leaves the voice open.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <>
      <div className="absolute inset-0 z-30" onClick={onClose} onContextMenu={(event) => { event.preventDefault(); onClose(); }} />
      <div
        role="menu"
        aria-label="Chart menu"
        style={{ left: at.x, top: at.y }}
        className="absolute z-40 w-64 rounded-control border border-rule bg-panel p-1 text-2xs shadow-pop"
      >
        <button type="button" role="menuitem" autoFocus disabled={at.alertPrice === null} onClick={() => { onAddAlert(null); onClose(); }} className={item}>
          <span>{at.alertPrice === null ? 'Create an alert' : t('Create an alert at {price}', { price: at.alertPrice })}</span>
        </button>
        {closeUnit && at.alertPrice !== null && (
          <button type="button" role="menuitem" onClick={() => { onAddAlert(closeUnit); onClose(); }} className={item}>
            <span>{t('Create an alert on the {unit} close at {price}', { unit: CLOSE_UNIT_COPY[closeUnit], price: at.alertPrice })}</span>
          </button>
        )}
        <span className="my-1 block h-px bg-rule" aria-hidden="true" />
        <button type="button" role="menuitem" disabled={indicators === 0} onClick={() => { onClearIndicators(); onClose(); }} className={item}>
          <span>Remove all indicators</span>
          <span className="text-muted">{indicators}</span>
        </button>
        <button type="button" role="menuitem" onClick={() => { onClearDrawings(); onClose(); }} className={item}>
          <span>Clear all drawings</span>
        </button>
      </div>
    </>
  );
}

export type AnalysisBridge = {
  visible: () => { from: number; to: number } | null;
  reloadDrawings: () => void;
  dropDrawings: (ids: readonly string[]) => void;
  // The object tree's actions on a drawing of the stock on screen.
  hideDrawing: (id: string, hidden: boolean) => void;
  lockDrawing: (id: string, locked: boolean) => void;
  dashDrawing: (id: string, dash: DrawingDash) => void;
  renameDrawing: (id: string, name: string) => void;
  removeDrawing: (id: string) => void;
  focusDrawing: (id: string) => void;
  resetView: () => void;
};

// What closing the position does, sold or bought back: its stop and target are cancelled once it is flat.
const closingSale = (p: { qty: string; account: string }) => t('Sell {qty} at market, on the {account}. Its stop and target are cancelled once the position is flat.', p);
const closingBuyback = (p: { qty: string; account: string }) => t('Buy back {qty} at market, on the {account}. Its stop and target are cancelled once the position is flat.', p);

export function Chart(props: Props) {
  const { instrument, period, plan, sizing, indicators, locked } = props;
  const container = useRef<HTMLDivElement>(null);
  const { chart, tokens, dataset, loadError, retrying, retry } = useKlineChart(container, props.onLastPrice, props.session);
  // The drawing selected for deletion.
  const [selected, setSelected] = useState<string | null>(null);
  const [note, setNote] = useState<{ id: string; text: string } | null>(null);
  const [fibEditing, setFibEditing] = useState<FibKind | null>(null);
  const [contextMenu, setContextMenu] = useState<(MenuAt & { price: number | null }) | null>(null);
  const [planEditing, setPlanEditing] = useState(false);
  const undoable = props.onUndoable;
  // The drawing whose settings are open (an Elliott wave, a rectangle, a line, an anchored VWAP); its look saved as its
  // tool's default on request. A default keeps where a text goes, never the text itself.
  const saveDefault = (look: object, tool: string) =>
    props.onDrawingPrefs({ ...props.drawingPrefs, defaults: { ...props.drawingPrefs.defaults, [tool]: 'text' in look ? { ...look, text: '' } : look } });
  const elliott = useRestyle<ElliottLook>((id, look) => drawings.restyle(id, look), saveDefault, undoable);
  const rect = useRestyle<RectLook>((id, look) => drawings.restyle(id, look), saveDefault, undoable);
  const line = useRestyle<LineLook>((id, look) => drawings.restyle(id, look), saveDefault, undoable);
  const vwap = useRestyle<VwapLook>((id, look) => drawings.restyle(id, look), saveDefault, undoable);
  // The plan before the first change made in its settings, for cancelling them, or undoing once closed. Not as they opened:
  // they may open on an order still being sent, its fields locked, and what left with it must not come back.
  const planBefore = useRef<({ plan: Plan | null } & ReturnType<Props['planUndo']>) | null>(null);
  const inSettings = <T,>(change: (value: T) => void) => (value: T) => {
    planBefore.current ??= { plan, ...props.planUndo() };
    change(value);
  };
  // The tool posed or a line dragged, changed here: each change kept with what puts it back.
  const posePlan = (side: Side | null) => {
    if (locked) return;
    if (side) undoable(props.planUndo().levels);
    props.onPlan(side);
  };
  const dragOrder = (orderId: string, price: number | null) => {
    const before = props.orderDrafts[orderId] ?? null;
    props.onOrderDrag(orderId, price);
    undoable(() => props.onOrderDrag(orderId, before));
  };
  // What the chart's buttons came to (an order moved at IBKR, a position closed), told a moment at its foot.
  const [closing, setClosing] = useState(false);
  // The desk order whose price and quantity are being edited, by id.
  const [editingOrder, setEditingOrder] = useState<string | null>(null);
  const [editingAlert, setEditingAlert] = useState<string | null>(null);
  // The desk order asked to be cancelled, waiting for the trader's confirmation.
  const [cancellingOrder, setCancellingOrder] = useState<string | null>(null);
  // Two desk orders a drop asked to make one, waiting for the trader's confirmation.
  const [merging, setMerging] = useState<Merge | null>(null);
  const held = props.account?.positions.find((p) => p.symbol === instrument.symbol && p.qty !== 0) ?? null;
  // A price confirmed or an order cancelled lets its draft go.
  const actions = useOrderActions(instrument.symbol, (orderId) => props.onOrderDrag(orderId, null), props.account?.simulated);
  const { outcome, setOutcome } = actions;
  const tickOf = useMemo(() => tickRule(instrument), [instrument]);

  useEffect(() => {
    chart?.setSymbol({ ticker: instrument.symbol, pricePrecision: tickDecimals(instrument.minTick), volumePrecision: 0 });
    setSelected(null);
  }, [chart, instrument.symbol, instrument.minTick]);

  useEffect(() => {
    chart?.setTimezone(barTimeZone(kPeriodOf(period).type));
    chart?.setPeriod(kPeriodOf(period));
  }, [chart, period]);

  useEffect(() => {
    if (!chart || !tokens) return;
    // The HLC area: the line of the closes without its wash, over the band of the highs and lows.
    const style = props.candleStyle;
    const hlc = style === 'hlc_area';
    const wash = hlc ? 'transparent' : chartOptions(tokens).styles.candle?.area?.backgroundColor;
    chart.setStyles({ candle: { type: hlc ? 'area' : style, area: { backgroundColor: wash } } });
    if (!hlc) chart.removeIndicator({ id: HLC_BAND });
    else if (chart.getIndicators({ id: HLC_BAND }).length === 0) chart.createIndicator({ name: HLC_BAND, id: HLC_BAND, paneId: CANDLE_PANE }, true);
  }, [chart, tokens, props.candleStyle]);

  useEffect(() => {
    if (chart) setPriceScale(chart, props.priceScale);
  }, [chart, props.priceScale]);
  // A phone's order opens on the last price, wherever the chart was, its own prices in view, and again on each unit of
  // time; closed, the chart is back on its last candles.
  const ordering = props.phone?.bare ?? false;
  const ordered = useRef(false);
  const levels = useEffectEvent(() => [...(plan ? [plan.entry, plan.stop, plan.target] : []), ...props.orderPreviews.map(({ price }) => price)]);
  useEffect(() => {
    // Its own candles in: around the last price of the stock before, they would be out of the axis.
    if (!chart || dataset !== `${instrument.symbol}|${props.period}` || (!ordering && !ordered.current)) return;
    ordered.current = ordering;
    if (ordering) return showOrder(chart, props.priceScale, levels());
    setPriceScale(chart, props.priceScale);
    chart.scrollToRealTime();
  }, [chart, dataset, ordering, props.priceScale]);

  // Alt+R, as on TradingView, or the rail's button; left to a field being typed in, and to a modal dialog open.
  const logarithmic = props.priceScale === 'logarithm';
  const toggleScale = () => props.onPriceScale(logarithmic ? 'normal' : 'logarithm');
  const reset = () => chart && resetView(chart, props.priceScale);
  // Alt+L switches the scale, as there too; Alt+S takes the chart as an image, as TradingView's camera.
  const { snapshotRef } = props;
  const snapshot: Snapshot = {
    take: () => (chart && tokens ? chartSnapshot(chart, tokens, `${instrument.symbol}, ${instrument.name.trim()}, ${period}, ${DATE_TIME.format(Date.now())}`, container.current?.clientWidth ?? 0) : Promise.resolve(null)),
    name: () => snapshotName(instrument.symbol, period),
  };
  useEffect(() => {
    snapshotRef.current = snapshot;
  });
  const resetKey = useEffectEvent((event: KeyboardEvent) => {
    if (!event.altKey || !['KeyR', 'KeyL', 'KeyS'].includes(event.code) || isEditable(event.target) || document.querySelector('dialog:modal') || !chart) return;
    event.preventDefault();
    if (event.code === 'KeyL') toggleScale();
    else if (event.code === 'KeyS') props.onSnapshot();
    else reset();
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => resetKey(event);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);

  useEffect(() => {
    if (!chart || !tokens || !dataset) return;
    // The axis writes every price with the decimals of the smallest tick (pricePrecision), not those of its level.
    const width = priceAxisWidth(chart, (price) => formatFixed(price, tickDecimals(instrument.minTick)), tokens);
    if (width) chart.setStyles({ yAxis: { size: width } });
  }, [chart, tokens, dataset, instrument.minTick]);

  const { visiblePricesRef } = props;
  useEffect(() => {
    visiblePricesRef.current = () => (chart ? visiblePrices(chart) : null);
  }, [chart, visiblePricesRef]);

  useIndicators(chart, tokens, indicators, instrument.symbol, period, props.phone !== null, props.alone, props.onIndicatorAction);
  const panes = indicatorPanes(indicators);
  // Each pane's tags laid out on its axis by one overlay (axis-tags.ts), the last price's with them.
  const tagPanes = [CANDLE_PANE, ...panes].join();
  useEffect(() => {
    if (!chart || !tokens) return;
    chart.setStyles({ candle: { priceMark: { last: { text: { show: false } } } } });
    for (const paneId of tagPanes.split(',')) {
      const id = `${AXIS_TAGS_OVERLAY}:${paneId}`;
      if (chart.getOverlays({ id }).length > 0) continue;
      chart.createOverlay({ id, name: AXIS_TAGS_OVERLAY, paneId, points: [{ value: 0 }], extendData: { tokens } satisfies AxisTagsData, lock: true, zLevel: AXIS_TAGS_LAYER });
    }
  }, [chart, tokens, tagPanes]);

  const drawings = useDrawings(chart, instrument.symbol, props.drawingPrefs, panes, props.hiddenDrawingIds, {
    onSelectionChange: (id, isSelected) => setSelected((current) => (isSelected ? id : current === id ? null : current)),
    onEditText: (id, text) => setNote({ id, text }),
    onEditFib: setFibEditing,
    onEditElliott: elliott.open,
    onEditRect: rect.open,
    onEditLine: line.open,
    onEditVwap: vwap.open,
    onUndoable: undoable,
  });
  useEffect(() => {
    props.analysisRef.current = {
      visible: () => {
        const data = chart?.getDataList() ?? [];
        const range = chart?.getVisibleRange();
        const from = range ? data[Math.max(0, range.from)]?.timestamp : undefined;
        const to = range ? data[Math.min(data.length, range.to) - 1]?.timestamp : undefined;
        return from !== undefined && to !== undefined ? { from, to } : null;
      },
      reloadDrawings: drawings.reload,
      dropDrawings: drawings.drop,
      hideDrawing: drawings.setHidden,
      lockDrawing: drawings.setLocked,
      dashDrawing: drawings.setDash,
      renameDrawing: drawings.rename,
      removeDrawing: drawings.remove,
      focusDrawing: drawings.focus,
      resetView: reset,
    };
  });
  // The stock's drawings, for the object tree beside the chart.
  const drawingsChanged = useEffectEvent((list: readonly Drawing[]) => props.onDrawings(list));
  useEffect(() => drawingsChanged(drawings.list), [drawings.list]);
  // The box describes the ticket's order and nothing else: the same sizing, measured the same way (audit of 23 Nov. 2026).
  usePlanOverlay(chart, tokens, dataset, {
    plan,
    sizing,
    orderType: props.planOrderType,
    lastPrice: props.lastPrice,
    instrument,
    locked,
    onPlanChange: props.onPlanChange,
    onSelectionChange: (isSelected) => setSelected((current) => (isSelected ? PLAN_ID : current === PLAN_ID ? null : current)),
    onEdit: () => setPlanEditing(true),
    onMoveStart: () => undoable(props.planUndo().levels),
    info: props.drawingPrefs.planInfo,
    currency: props.account?.baseCurrency ?? DEFAULT_CURRENCY,
    period,
  });
  useSessionLine(chart, tokens, dataset, { quote: props.quote, shown: props.session, tickOf });
  useCompanyEvents(chart, tokens, dataset, props.company);
  useTradeFills(chart, tokens, dataset, instrument.symbol, held?.qty ?? null, tickOf, props.drawingPrefs.fillsShown);
  useAccountLines(chart, tokens, dataset, {
    instrument,
    account: props.account,
    lastPrice: props.lastPrice,
    orderDrafts: props.orderDrafts,
    onOrderDrag: dragOrder,
    previews: props.orderPreviews,
    onPreviewDrag: props.onPreviewDrag,
    onOrderConfirm: actions.confirmPrice,
    onOrderDiscard: (orderId) => dragOrder(orderId, null),
    onClosePosition: () => setClosing(true),
    onOrderEdit: setEditingOrder,
    onOrderCancel: setCancellingOrder,
    onOrderMerge: (fromId, intoId) => {
      const orders = props.account?.orders ?? [];
      const from = orders.find((o) => o.id === fromId);
      const into = orders.find((o) => o.id === intoId);
      if (from && into) setMerging({ from, into });
    },
    alerts: props.alerts,
    onAlertMove: (alertId, price) => props.onAlertChange(alertId, price),
    onAlertRemove: props.onAlertRemove,
    onAlertEdit: setEditingAlert,
  });

  useDeleteKey(
    selected !== null,
    () => {
      if (selected === PLAN_ID && locked) return;
      if (selected === PLAN_ID) posePlan(null);
      else if (selected) drawings.remove(selected);
      setSelected(null);
    },
  );

  useClipboardKeys(
    () => selected !== null && selected !== PLAN_ID && drawings.copy(selected),
    () => drawings.paste(),
  );

  const { phone } = props;
  // A double tap gives the candles, or the indicator under it, the whole screen; another gives the rest back.
  useDoubleTap(container, phone !== null && !phone.bare, (x, y) => {
    // A drawing or the plan, which the first tap selected, opens its settings; the scale fits the prices again.
    if (!chart || selected !== null || x > (chart.getSize(CANDLE_PANE, 'main')?.width ?? 0)) return;
    const under = paneAt(chart, indicators, y);
    if (!under) return;
    // klinecharts lets its crosshair go on nothing, which its type leaves out.
    chart.executeAction('onCrosshairChange', undefined as unknown as Crosshair);
    props.onFull?.(props.full ? false : under === 'candles' || under);
  });
  // No button over a phone's candles: the legend goes up to the top, its rows apart enough for a finger, its names clear
  // over the bars of a pane one row high.
  useEffect(() => {
    if (!chart || !tokens) return;
    const row = legendMargins(phone !== null, chart.getStyles().indicator.tooltip.title.size);
    chart.setStyles({ candle: { tooltip: { offsetTop: phone ? 0 : LEGEND_TOP } }, indicator: { tooltip: { title: { ...row, color: phone ? tokens.ink : tokens['ink-2'] }, legend: row } } });
  }, [chart, tokens, phone === null]);
  // Buy and sell: each opens the order of its side, its prices from the last one; the trade tool shows only if the
  // trader asks for it.
  const orderButton = (side: Side) => (
    <button
      key={side}
      type="button"
      disabled={props.lastPrice === null || locked}
      // The order's window on that side; with the tool on, the plan turned or posed, undoable as from the rail.
      onClick={() => {
        props.onOrder(side);
        if (plan && !phone) posePlan(side);
      }}
      className={`btn h-9 text-base disabled:opacity-50 ${phone ? 'min-w-0 flex-1' : 'min-w-28'} ${SIDE_LOOK[side]}`}
    >
      {SIDE_COPY[side].newPlan}
    </button>
  );

  // A phone has no key to take it off with: the ticket's own closing does.
  const hint = !phone && !locked && selected === PLAN_ID ? 'Plan selected: Backspace removes it, a click elsewhere keeps it.' : null;

  return (
    <div className="flex h-full min-h-0 max-desk:flex-col">
      {/* No drawing on a phone: the rail gives the whole width to the chart. */}
      <div className="border-r border-rule bg-panel max-desk:hidden">
        <ToolRail
          activeTool={drawings.activeTool}
          planSide={plan?.side ?? null}
          canPlan={props.lastPrice !== null}
          prefs={props.drawingPrefs}
          symbol={instrument.symbol}
          onPrefs={props.onDrawingPrefs}
          onTool={drawings.toggleTool}
          onPlan={posePlan}
          onClear={drawings.clear}
          style={{ candleStyle: props.candleStyle, onCandleStyle: props.onCandleStyle, priceScale: props.priceScale, onPriceScale: props.onPriceScale }}
          onReset={reset}
          full={props.full}
          onFull={props.onFull}
        />
      </div>
      <div
        className="relative min-w-0 flex-1 max-desk:min-h-0"
        onContextMenu={(event) => {
          event.preventDefault();
          // A finger laid on the chart reads a candle (CandleReading): Android would open the menu over it.
          if ((event.nativeEvent as PointerEvent).pointerType === 'touch') return;
          const box = event.currentTarget.getBoundingClientRect();
          const y = event.clientY - box.top;
          // An alert needs the last price too: it tells the side the price must reach it from.
          const at = chart && props.lastPrice !== null ? priceAt(chart, y) : null;
          const price = at === null ? null : snapToTick(at, tickOf);
          setContextMenu({ x: event.clientX - box.left, y, price, alertPrice: price === null ? null : formatPrice(price, tickOf) });
        }}
      >
        <div ref={container} className="h-full w-full" />
        {contextMenu && (
          <ContextMenu
            at={contextMenu}
            closeUnit={CloseUnit.safeParse(period).data ?? null}
            indicators={indicators.length}
            onAddAlert={(closeUnit) => contextMenu.price !== null && props.onAlertAdd(contextMenu.price, closeUnit)}
            onClearIndicators={props.onIndicatorsClear}
            onClearDrawings={drawings.clear}
            onClose={() => setContextMenu(null)}
          />
        )}
        {/* Atop the legend, as on TradingView. */}
        {!phone && (
          <div className="absolute top-2 left-2 z-10 flex items-center gap-2">
            {props.full && <span className="px-1.5 text-base font-bold">{instrument.symbol}</span>}
            {sideOptions().map(({ value }) => orderButton(value))}
          </div>
        )}
        {phone && (
          <CandleReading key={`${instrument.symbol}|${period}|${props.full}`} chart={chart} container={container} tickOf={tickOf} canAlert={props.lastPrice !== null} onAlert={(price) => props.onAlertAdd(price, null)} />
        )}
        {/* IBKR may take seconds for a long history (weeks, months, quarters of a stock at Xetra): the chart says so. */}
        {!loadError && dataset !== `${instrument.symbol}|${props.period}` && (
          <p role="status" className="absolute inset-x-0 top-12 z-10 mx-auto w-fit rounded-control border border-rule bg-panel px-3 py-2 text-2xs text-ink-2">
            Loading bars…
          </p>
        )}
        {/* Cut from IBKR, the caution under the bar already says it: the bars' failure would say it a second time. */}
        {loadError && props.account?.connected !== false && (
          <p
            role="alert"
            className="absolute inset-x-0 top-12 z-10 mx-auto w-fit max-w-[80%] rounded-control border border-critical bg-panel px-3 py-2 text-critical-ink"
          >
            {loadError}{' '}
            <button type="button" disabled={retrying} aria-busy={retrying} onClick={retry} className="ml-2 text-set underline disabled:text-muted disabled:no-underline">
              {retrying ? 'Loading…' : 'Retry'}
            </button>
          </p>
        )}
        {drawings.syncError && (
          <p role="alert" className="absolute bottom-10 left-1/2 z-10 w-fit max-w-[80%] -translate-x-1/2 rounded-control border border-critical bg-panel px-3 py-2 text-2xs text-critical-ink">
            {drawings.syncError}
          </p>
        )}
        {outcome && (
          <p
            role={outcome.ok ? 'status' : 'alert'}
            className={`absolute right-14 bottom-20 z-10 w-fit max-w-[70%] rounded-control border bg-panel px-3 py-1.5 text-2xs ${outcome.ok ? 'border-good text-ink' : 'border-critical text-critical-ink'}`}
          >
            {outcome.text}
          </p>
        )}
        {hint && (
          <p
            role="status"
            className="absolute right-14 bottom-12 z-10 w-fit max-w-[60%] rounded-control border border-set bg-panel px-3 py-1.5 text-2xs text-ink"
          >
            {hint}
          </p>
        )}
      </div>
      {phone && !phone.bare && (
        <div className={`shrink-0 border-t border-rule bg-panel ${props.full ? 'pb-(--foot)' : ''}`}>
          <div className="flex h-12 items-center">
            {/* The bar that names the stock is out of the way then. */}
            {props.full && <span className="shrink-0 pl-3 font-bold">{instrument.symbol}</span>}
            <div className="flex min-w-0 flex-1 items-center px-1">{phone.tools}</div>
            {/* The way back after a drag and a pinch: here on the whole screen, among the chart's tools otherwise. */}
            {props.full && (
              <button type="button" onClick={reset} aria-label="Reset view" className={`${toolClass} shrink-0 rounded-none border-l border-rule`}>
                {RESET_ICON}
              </button>
            )}
            {props.onFull && <FullScreenButton full={props.full} onFull={props.onFull} className={`${toolClass} shrink-0 rounded-none border-l border-rule`} />}
          </div>
          {!props.full && (
            <div className="flex h-15 items-center gap-2 border-t border-rule px-3">
              {orderButton('LONG')}
              {phone.hermes}
              {orderButton('SHORT')}
            </div>
          )}
        </div>
      )}
      <Dialog open={note !== null} label="Drawing text" onClose={() => setNote(null)} className="mt-[20vh] w-[min(420px,calc(100vw-32px))]">
        {note && (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              drawings.setText(note.id, note.text.trim());
              setNote(null);
            }}
            className="grid gap-3 p-4"
          >
            <label className="grid gap-1.5">
              <span className="font-bold">Drawing text</span>
              <textarea
                autoFocus
                rows={3}
                value={note.text}
                onChange={(event) => setNote({ ...note, text: event.target.value })}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter' || event.shiftKey) return;
                  event.preventDefault();
                  event.currentTarget.form?.requestSubmit();
                }}
                className="field resize-none py-2"
                placeholder="What this level means to you"
              />
            </label>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setNote(null)} className="btn btn-secondary">
                Cancel
              </button>
              <button type="submit" className="btn btn-primary">
                Save
              </button>
            </div>
          </form>
        )}
      </Dialog>
      <AlertEdit
        alert={props.alerts.find((a) => a.id === editingAlert) ?? null}
        tickOf={tickOf}
        onSave={(price, settings) => editingAlert && props.onAlertChange(editingAlert, price, settings)}
        onRemove={() => editingAlert && props.onAlertRemove(editingAlert)}
        onClose={() => setEditingAlert(null)}
      />
      <OrderEdit
        order={props.account?.orders.find((o) => o.id === editingOrder) ?? null}
        account={props.account}
        tickOf={tickOf}
        onDone={setOutcome}
        onCancelOrder={setCancellingOrder}
        onClose={() => setEditingOrder(null)}
        extendedHours={hasExtendedHours(instrument)}
      />
      <MergeOrdersDialog
        merge={merging}
        account={props.account}
        tickOf={tickOf}
        onConfirm={({ from, into }) => actions.merge(from.id, into.id, from.qty + into.qty)}
        onClose={() => setMerging(null)}
      />
      <CancelOrderDialog
        order={props.account?.orders.find((o) => o.id === cancellingOrder) ?? null}
        account={props.account}
        tickOf={tickOf}
        onConfirm={(order) => actions.cancel(order.id)}
        onClose={() => setCancellingOrder(null)}
      />
      <Dialog open={closing && held !== null} label="Close position" onClose={() => setClosing(false)} className="mt-[20vh] w-[min(420px,calc(100vw-32px))]">
        {held && (
          <div className="grid gap-4 p-4">
            <h2 className="font-bold">{t('Close {symbol}', { symbol: instrument.symbol })}</h2>
            <p className="text-ink-2">
              {(held.qty > 0 ? closingSale : closingBuyback)({
                qty: cryptoTicker(instrument.symbol) ? `${formatQty(Math.abs(held.qty))} ${cryptoTicker(instrument.symbol)}` : t('{count} shares', { count: Math.abs(held.qty) }),
                account: MODE_COPY[props.account ? accountChoice(props.account) : 'paper'].account.toLowerCase(),
              })}
            </p>
            {standInNote(props.account) && <p className="text-warning">{standInNote(props.account)}</p>}
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setClosing(false)} className="btn btn-secondary">
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  setClosing(false);
                  actions.closePosition();
                }}
                className="btn btn-danger"
              >
                Close at market
              </button>
            </div>
          </div>
        )}
      </Dialog>
      <PlanSettings
        open={planEditing && plan !== null}
        plan={plan}
        sizing={sizing}
        tickOf={tickOf}
        currency={props.account?.baseCurrency ?? DEFAULT_CURRENCY}
        locked={locked}
        onPlanChange={inSettings(props.onPlanChange)}
        onSideChange={inSettings(props.onPlan)}
        onRiskPctChange={inSettings(props.onRiskPctChange)}
        onSharesChange={inSettings(props.onSharesChange)}
        info={props.drawingPrefs.planInfo}
        onInfoChange={(planInfo) => props.onDrawingPrefs({ ...props.drawingPrefs, planInfo })}
        onCancel={() => {
          planBefore.current?.whole();
          planBefore.current = null;
        }}
        onClose={() => {
          setPlanEditing(false);
          const before = planBefore.current;
          planBefore.current = null;
          const { tool } = props.planUndo();
          if (before && JSON.stringify(before.plan) !== JSON.stringify(plan)) undoable(() => before.levels(tool));
        }}
      />
      <FibSettings
        kind={fibEditing}
        settings={props.drawingPrefs.fib}
        onChange={(kind, style) => props.onDrawingPrefs({ ...props.drawingPrefs, fib: { ...props.drawingPrefs.fib, [kind]: style } })}
        templates={props.drawingPrefs.templates}
        onTemplates={(templates) => props.onDrawingPrefs({ ...props.drawingPrefs, templates })}
        onClose={() => setFibEditing(null)}
      />
      <ElliottSettings
        look={elliott.look}
        onChange={elliott.onChange}
        onCancel={elliott.onCancel}
        onDone={elliott.onDone}
        tool={elliott.tool}
        onSaveDefault={elliott.onSaveDefault}
        templates={props.drawingPrefs.templates}
        onTemplates={(templates) => props.onDrawingPrefs({ ...props.drawingPrefs, templates })}
      />
      <RectSettings look={rect.look} tool={rect.tool} onChange={rect.onChange} onSaveDefault={rect.onSaveDefault} onCancel={rect.onCancel} onDone={rect.onDone} />
      <LineSettings look={line.look} tool={line.tool} onChange={line.onChange} onSaveDefault={line.onSaveDefault} onCancel={line.onCancel} onDone={line.onDone} />
      <VwapSettings look={vwap.look} tool={vwap.tool} onChange={vwap.onChange} onSaveDefault={vwap.onSaveDefault} onCancel={vwap.onCancel} onDone={vwap.onDone} />
    </div>
  );
}
