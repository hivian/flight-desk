import { registerOverlay, type Overlay, type OverlayFigure, type Point } from 'klinecharts';
import { LEVEL_COPY, planIssueMessage, ORDER_TYPE_COPY } from '../../../shared/copy.ts';
import { distancePct, measuredPlan, planIssue, sizePlan, snapToTick, unsized, type Plan, type Sizing, type TickRule } from '../../../shared/risk.ts';
import type { ListingCurrency, PlanLevel, Side, OrderType } from '../../../shared/schemas.ts';
import { formatFixed, formatMoney, formatPct, formatPrice, formatR } from '../format.ts';
import { LEVEL_STYLE, levelTagColors } from '../plan-levels.ts';
import { withAlpha, type Tokens } from '../tokens.ts';
import { FIGURE_SEPARATOR } from './account-lines.ts';
import type { AxisTag } from './axis-tags.ts';
import type { PlanInfo } from './chart-prefs.ts';
import { LABEL_INSET, LABEL_PADDING, tagFigure, tagHeight } from './theme.ts';
import { t } from '../../../shared/i18n.ts';

export const POSITION_OVERLAY = 'position';
export const OVERLAY_LEVELS = ['entry', 'stop', 'target'] as const satisfies readonly PlanLevel[];

// `info`: the figures written on the box, each shown or not; `currency`: the account's, of its amounts; `figures`:
// whether the chips are drawn at all, under the pointer or while the plan is held, so that the candles stay readable.
// orderType and lastPrice: an order at the market fills at the market, its figures are measured from the last price, as
// the ticket and the engine measure them. volatility: the stock's ATR and ADR in price, the stop's and the target's
// distances told in them; null while unknown.
export type PositionData = {
  side: Side;
  sizing: Sizing;
  tickOf: TickRule;
  tokens: Tokens;
  info: PlanInfo;
  currency: ListingCurrency;
  orderType: OrderType;
  lastPrice: number | null;
  figures: boolean;
  volatility: { atr: number | null; adr: number | null };
};

const LABEL_GAP = 5;
const WASH = 0.12;
const ENTRY_WEIGHT = 700;
// A level is grabbed within this many pixels of its line, or on its chip: the band that catches the press.
const GRAB_HALF = 8;
const GRAB_PREFIX = 'grab:';
// The level a pressed figure belongs to, by its key; null for the box itself.
export const grabbedLevel = (key: string | undefined): PlanLevel | null =>
  key?.startsWith(GRAB_PREFIX) ? (key.slice(GRAB_PREFIX.length) as PlanLevel) : null;

export function planFromPoints(side: Side, points: ReadonlyArray<Partial<Point>>, tickOf: TickRule): Plan {
  const plan: Plan = { side, entry: Number.NaN, stop: Number.NaN, target: Number.NaN };
  OVERLAY_LEVELS.forEach((level, i) => {
    plan[level] = snapToTick(points[i]?.value ?? Number.NaN, tickOf);
  });
  return plan;
}

export const pointsFromPlan = (plan: Plan, timestamp: number) =>
  OVERLAY_LEVELS.map((level) => ({ timestamp, value: plan[level] }));

// Each level's figures on a chip of its colour, as its axis tag, against the right edge: in the room after the last
// candle rather than over it.
const chip = (x: number, y: number, content: string, baseline: CanvasTextBaseline, level: PlanLevel, tokens: Tokens): OverlayFigure =>
  tagFigure(x, y, content, levelTagColors(level, tokens), tokens, { align: 'right', baseline, padding: LABEL_PADDING, weight: level === 'entry' ? ENTRY_WEIGHT : 400 });

// Each level's price on the axis, at its line's height, stacked with the pane's other tags (axis-tags.ts).
export function planAxisTags(overlay: Overlay): AxisTag[] {
  const data = overlay.extendData as PositionData | undefined;
  if (!data) return [];
  const plan = planFromPoints(data.side, overlay.points, data.tickOf);
  return OVERLAY_LEVELS.flatMap((level, i) => {
    const value = overlay.points[i]?.value;
    return value === undefined ? [] : [{ value, text: formatPrice(plan[level], data.tickOf), colors: levelTagColors(level, data.tokens) }];
  });
}

export function registerPositionOverlay(): void {
  registerOverlay<PositionData>({
    name: POSITION_OVERLAY,
    totalStep: OVERLAY_LEVELS.length + 1,
    needDefaultPointFigure: false,
    needDefaultXAxisFigure: false,
    needDefaultYAxisFigure: false,
    createPointFigures: ({ coordinates, bounding, overlay }) => {
      const data = overlay.extendData;
      const [entry, stop, target] = coordinates;
      if (!data || !entry || !stop || !target) return [];
      const { tokens, tickOf } = data;
      const plan = planFromPoints(data.side, overlay.points, tickOf);
      const atMarket = data.orderType === 'MKT' && data.lastPrice !== null && data.lastPrice > 0;
      const measured = measuredPlan(plan, data.orderType, data.lastPrice);
      const sized = sizePlan(measured, data.sizing);
      const issue = planIssue(plan);
      const left = entry.x;
      const right = bounding.width;
      const zone = (y1: number, y2: number, level: PlanLevel): OverlayFigure => ({
        type: 'rect',
        attrs: { x: left, y: Math.min(y1, y2), width: Math.max(right - left, 0), height: Math.abs(y2 - y1) },
        styles: { style: 'fill', color: withAlpha(tokens[LEVEL_STYLE[level].color], WASH) },
      });
      const line = (y: number, level: PlanLevel): OverlayFigure => {
        const style = LEVEL_STYLE[level];
        return {
          type: 'line',
          attrs: { coordinates: [{ x: left, y }, { x: right, y }] },
          styles: { style: 'solid', color: tokens[style.color], size: style.width },
        };
      };
      const rewardDirection = Math.sign(target.y - entry.y) || -1;
      const towards = (direction: number): CanvasTextBaseline => (direction > 0 ? 'top' : 'bottom');
      const x = right - LABEL_INSET;
      // The band a level is grabbed by: round its line, and over its chip. Last of the figures: the press lands on it
      // before the box. Dragging it moves the level alone; the box elsewhere, and the entry, move the whole plan.
      const band = (level: PlanLevel, y: number, chipDirection: number): OverlayFigure => {
        const chipFar = y + chipDirection * (LABEL_GAP + tagHeight(tokens) + 2);
        const top = Math.min(y - GRAB_HALF, chipFar);
        return { type: 'rect', key: `${GRAB_PREFIX}${level}`, attrs: { x: left, y: top, width: Math.max(right - left, 0), height: Math.max(y + GRAB_HALF, chipFar) - top }, styles: { style: 'fill', color: 'transparent' } };
      };
      const price = (level: PlanLevel) => `${LEVEL_COPY[level].label} ${formatPrice(plan[level], tickOf)}`;
      const fromEntry = (level: PlanLevel) => t('à {pct}', { pct: formatPct(distancePct(measured, level), 1, true) });
      // The same distance in the stock's volatility: is the stop beyond its noise, the target within a day's range.
      // Two decimals under one: a tight stop is a fraction of a day's range, not nothing.
      const { info } = data;
      const multiple = (ratio: number) => formatFixed(ratio, ratio < 1 ? 2 : 1);
      const inVolatility = (level: PlanLevel) => {
        const distance = Math.abs(plan[level] - measured.entry);
        const { atr, adr } = data.volatility;
        return [info.atr && atr ? `${multiple(distance / atr)} ATR` : '', info.adr && adr ? `${multiple(distance / adr)} ADR` : ''].filter(Boolean).join(' · ');
      };
      // What the target would bring and the stop would cost, in the account's currency.
      // Unsigned, as the ticket writes the loss and the gain: the chip's colour carries the sign.
      const amount = (value: number) => formatMoney(Math.abs(value), data.currency);
      // A level's chip of the figures shown, none when every one of them is hidden.
      const chipOf = (level: PlanLevel, y: number, baseline: CanvasTextBaseline, figures: (string | false | null)[]) => {
        if (!data.figures) return [];
        const shown = figures.filter((figure): figure is string => typeof figure === 'string' && figure !== '');
        return shown.length === 0 ? [] : [chip(x, y, shown.join(FIGURE_SEPARATOR), baseline, level, tokens)];
      };

      return [
        zone(entry.y, stop.y, 'stop'),
        zone(entry.y, target.y, 'target'),
        line(stop.y, 'stop'),
        line(target.y, 'target'),
        line(entry.y, 'entry'),
        ...chipOf('target', target.y - rewardDirection * LABEL_GAP, towards(-rewardDirection), [
          info.prices && price('target'),
          info.amounts && sized && !unsized(data.sizing) && amount(sized.rewardAmount),
          info.r && sized && formatR(sized.rewardR, true),
          info.percent && fromEntry('target'),
          inVolatility('target'),
        ]),
        // An incoherent plan says what is wrong with it, whatever is shown: the ticket's words.
        ...chipOf('entry', entry.y + rewardDirection * LABEL_GAP, towards(rewardDirection), [
          // The side first: the colours alone would not say which way the trade goes.
          `${plan.side === 'LONG' ? t('▲ Achat') : t('▼ Vente')}${info.prices ? (atMarket ? ` ${ORDER_TYPE_COPY.MKT.word} ≈ ${formatPrice(measured.entry, tickOf)}` : ` ${formatPrice(plan.entry, tickOf)}`) : ''}`,
          issue ? planIssueMessage(issue, plan.side).replace(/\.$/, '') : sized && !unsized(data.sizing) && info.shares && t('{count} action', { count: sized.qty }),
        ]),
        // On the far side of the stop line, away from the entry: a tight stop would put it over the entry's chip.
        ...chipOf('stop', stop.y - rewardDirection * LABEL_GAP, towards(-rewardDirection), [
          info.prices && price('stop'),
          info.amounts && sized && !unsized(data.sizing) && amount(sized.riskAmount),
          info.percent && fromEntry('stop'),
          inVolatility('stop'),
        ]),
        band('target', target.y, -rewardDirection),
        band('stop', stop.y, -rewardDirection),
        band('entry', entry.y, rewardDirection),
      ];
    },
  });
}
