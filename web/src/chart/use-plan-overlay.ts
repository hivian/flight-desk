import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { useIncognito } from '../incognito.ts';
import type { Chart as KChart, Overlay } from 'klinecharts';
import { tickRule, type Plan, type Sizing } from '../../../shared/risk.ts';
import type { ListingCurrency, Instrument, PlanLevel, OrderType, Period } from '../../../shared/schemas.ts';
import { volatilityNow } from './custom-indicators.ts';
import type { PlanInfo } from './chart-prefs.ts';
import type { Tokens } from '../tokens.ts';
import { grabbedLevel, OVERLAY_LEVELS, planFromPoints, pointsFromPlan, POSITION_OVERLAY, type PositionData } from './position-overlay.ts';

export const PLAN_ID = 'plan';
// The box lies under every other overlay, the order lines and the drawings, and stays there when hovered: klinecharts
// raises a hovered overlay above the others, and the box's zones, the width of the chart, then took every press meant for
// a target line or a drawing over them. What is drawn on top is what takes the press (23 Nov. 2026).
export const PLAN_LAYER = -1;

type PlanOverlayOptions = {
  plan: Plan | null;
  sizing: Sizing | null;
  instrument: Instrument;
  locked: boolean;
  onPlanChange: (plan: Plan) => void;
  // Selected with a click, like a drawing, so that the delete keys take it off.
  onSelectionChange: (selected: boolean) => void;
  // A double click on it opens its settings.
  onEdit: () => void;
  // Grabbed to be moved: the plan as it was, for the move to be undone.
  onMoveStart: (before: Plan) => void;
  // The figures shown on its box; the account's currency, of its amounts.
  info: PlanInfo;
  currency: ListingCurrency;
  // The plan's order type and the last price: at the market, the figures are measured from the last price.
  orderType: OrderType;
  lastPrice: number | null;
  // The chart's unit: the ATR the stop and target are told in is the unit's, the ADR the days'.
  period: Period;
};

const NO_VOLATILITY: PositionData['volatility'] = { atr: null, adr: null };

export function usePlanOverlay(
  chart: KChart | null,
  tokens: Tokens | null,
  dataset: string | null,
  { plan, sizing, instrument, locked, onPlanChange, onSelectionChange, onEdit, onMoveStart, info, currency, orderType, lastPrice, period }: PlanOverlayOptions,
) {
  const dragging = useRef(false);
  // What a press took hold of: a level's band, which moves that level alone, or the box, which moves the whole plan.
  // The points as they were when it began: the others are put back at each move, and every one stays at the anchor.
  const grabbed = useRef<{ level: PlanLevel | null; points: Overlay['points'] } | null>(null);
  // The chips of figures come out under the pointer, or while the plan is selected: the prices stay on the axis.
  const hovered = useRef(false);
  const selected = useRef(false);
  const anchoredTo = useRef<string | null>(null);
  const tickOf = useMemo(() => tickRule(instrument), [instrument]);
  const [volatility, setVolatility] = useState(NO_VOLATILITY);
  const positionData = (current: Plan, currentSizing: Sizing, currentTokens: Tokens): PositionData => ({
    side: current.side,
    sizing: currentSizing,
    tickOf,
    tokens: currentTokens,
    info,
    currency,
    orderType,
    lastPrice,
    figures: hovered.current || selected.current || dragging.current,
    volatility,
  });
  // The chips shown or hidden as the pointer comes and goes.
  const refigure = useEffectEvent((target: KChart) => {
    if (plan && sizing && tokens && target.getOverlays({ id: PLAN_ID }).length > 0) target.overrideOverlay({ id: PLAN_ID, extendData: positionData(plan, sizing, tokens) });
  });

  const report = useEffectEvent((overlay: Overlay) => {
    if (!plan) return;
    const next = planFromPoints(plan.side, overlay.points, tickOf);
    onPlanChange(next);
  });
  // klinecharts moves every point with a press on the box: a level's band keeps the two others where they were.
  const constrain = (overlay: Overlay) => {
    const held = grabbed.current;
    if (!held) return;
    overlay.points.forEach((point, i) => {
      const before = held.points[i];
      if (!before) return;
      point.timestamp = before.timestamp;
      point.dataIndex = before.dataIndex;
      if (held.level !== null && held.level !== 'entry' && OVERLAY_LEVELS[i] !== held.level) point.value = before.value;
    });
  };

  const select = useEffectEvent((selected: boolean) => onSelectionChange(selected));
  const edit = useEffectEvent(() => onEdit());
  const moveStarted = useEffectEvent(() => plan && onMoveStart(plan));

  // Whether the box was drawn: none on a chart without bars yet. It starts at the last candle, as a position tool
  // posed on TradingView's right margin: the candles stay readable, the box lives in the room after them.
  const create = useEffectEvent((target: KChart): boolean => {
    if (!plan || !sizing || !tokens) return false;
    const start = target.getDataList().at(-1);
    if (!start) return false;
    target.createOverlay({
      id: PLAN_ID,
      name: POSITION_OVERLAY,
      points: pointsFromPlan(plan, start.timestamp),
      extendData: positionData(plan, sizing, tokens),
      lock: locked,
      zLevel: PLAN_LAYER,
      fixedZLevel: true,
      onSelected: ({ chart: owner }) => {
        selected.current = true;
        refigure(owner);
        select(true);
      },
      onDeselected: ({ chart: owner }) => {
        selected.current = false;
        refigure(owner);
        select(false);
      },
      onRemoved: () => {
        selected.current = false;
        hovered.current = false;
        select(false);
      },
      onMouseEnter: ({ chart: owner }) => {
        hovered.current = true;
        refigure(owner);
      },
      onMouseLeave: ({ chart: owner }) => {
        hovered.current = false;
        refigure(owner);
      },
      onDoubleClick: () => edit(),
      onPressedMoveStart: ({ overlay, figure }) => {
        dragging.current = true;
        grabbed.current = { level: grabbedLevel(figure?.key), points: overlay.points.map((point) => ({ ...point })) };
        moveStarted();
      },
      onPressedMoving: ({ overlay }) => {
        constrain(overlay);
        report(overlay);
      },
      onPressedMoveEnd: ({ overlay }) => {
        constrain(overlay);
        dragging.current = false;
        grabbed.current = null;
        report(overlay);
      },
    });
    return true;
  });

  const hasPlan = plan !== null && sizing !== null;

  // Measured again with each price: the last bar's range moves the ATR.
  useEffect(() => {
    if (!chart || !dataset || !hasPlan) return;
    let live = true;
    void volatilityNow(chart.getDataList(), instrument.symbol, period).then((next) => {
      if (live) setVolatility((current) => (current.atr === next.atr && current.adr === next.adr ? current : next));
    });
    return () => {
      live = false;
    };
  }, [chart, dataset, hasPlan, lastPrice, instrument.symbol, period]);

  useEffect(() => {
    if (!chart || !tokens) return;
    if (!hasPlan || anchoredTo.current !== dataset) {
      chart.removeOverlay({ id: PLAN_ID });
      anchoredTo.current = null;
    }
    if (!hasPlan) return;
    if (dataset && anchoredTo.current === null && create(chart)) anchoredTo.current = dataset;
  }, [chart, tokens, hasPlan, dataset]);

  // The amounts' mask read by the box's figures as they are drawn: drawn again when it turns.
  const incognito = useIncognito();
  useEffect(() => {
    if (!chart || !tokens || !plan || !sizing) return;
    const overlay = chart.getOverlays({ id: PLAN_ID })[0];
    if (!overlay) return;
    const anchor = overlay.points[0]?.timestamp;
    chart.overrideOverlay({
      id: PLAN_ID,
      extendData: positionData(plan, sizing, tokens),
      lock: locked,
      ...(dragging.current || anchor === undefined ? {} : { points: pointsFromPlan(plan, anchor) }),
    });
  }, [chart, tokens, plan, sizing, locked, tickOf, dataset, info, currency, orderType, lastPrice, incognito, volatility]);
}
