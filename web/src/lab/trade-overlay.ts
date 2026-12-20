import { registerOverlay, type OverlayFigure } from 'klinecharts';
import type { LabTrade } from '../../../shared/lab.ts';
import type { PlanLevel } from '../../../shared/schemas.ts';
import { tagFigure } from '../chart/theme.ts';
import { LEVEL_STYLE, levelTagColors } from '../plan-levels.ts';
import type { Tokens } from '../tokens.ts';

export const TRADE_PLAN_OVERLAY = 'labTradePlan';
// A level of a trade's plan held from one bar to another: the stop's moves follow one another as steps, `join` the
// price it stepped from. Dotted: a level the records do not date. Its tag above the line or under it, away from the trade;
// `before`: ending where the line starts, out of the trade's bars (a plan's first levels), else starting there.
export type PlanSegment = { level: PlanLevel; from: number; to: number; price: number; join: number | null; label: string | null; above: boolean; dotted: boolean; before: boolean };
export type TradePlanData = { segments: PlanSegment[]; tokens: Tokens };
const DOTS = [2, 3];

// A trade's entry, stop and target over its bars, in the ticket's colours, each with its tag where it starts.
export function registerTradePlanOverlay(): void {
  registerOverlay<TradePlanData>({
    name: TRADE_PLAN_OVERLAY,
    totalStep: 2,
    lock: true,
    needDefaultPointFigure: false,
    needDefaultXAxisFigure: false,
    needDefaultYAxisFigure: false,
    createPointFigures: ({ overlay, xAxis, yAxis }) => {
      const data = overlay.extendData;
      if (!data || !xAxis || !yAxis) return [];
      const t = data.tokens;
      return data.segments.flatMap((segment): OverlayFigure[] => {
        const { color, width } = LEVEL_STYLE[segment.level];
        const styles = { color: t[color], size: width, style: segment.dotted ? 'dashed' : 'solid', dashedValue: DOTS };
        const from = xAxis.convertTimestampToPixel(segment.from);
        const to = xAxis.convertTimestampToPixel(segment.to);
        const y = yAxis.convertToPixel(segment.price);
        const figures: OverlayFigure[] = [{ type: 'line', attrs: { coordinates: [{ x: from, y }, { x: to, y }] }, styles, ignoreEvent: true }];
        if (segment.join !== null) figures.push({ type: 'line', attrs: { coordinates: [{ x: from, y: yAxis.convertToPixel(segment.join) }, { x: from, y }] }, styles, ignoreEvent: true });
        if (segment.label) figures.push(tagFigure(segment.before ? from - 2 : from + 2, y, segment.label, levelTagColors(segment.level, t), t, { align: segment.before ? 'right' : 'left', baseline: segment.above ? 'bottom' : 'top' }));
        return figures;
      });
    },
  });
}

type Labels = { entry: (price: number) => string; level: (level: 'stop' | 'target', price: number) => string; moved: (price: number) => string; undated: (level: 'stop' | 'target', price: number) => string };

// What the chart draws of a trade: its entry from the fill to the exit, its stop and target from the order's bar, each
// move dated by the records a step on the bar after the one Hermes read (it acts from the next), a move they do not
// date as two dotted levels over the span it fell in. `end`: the last bar shown, for a trade still open. The entry's
// tag only for an average of several fills: one fill's mark already says its price.
export function planSegments(trade: LabTrade, barTimes: readonly number[], end: number, labels: Labels): PlanSegment[] {
  const plan = trade.plan;
  const long = trade.side === 'LONG';
  const entryAt = trade.steps.find((step) => step.kind === 'fill' && step.role === 'entry')?.at ?? trade.openedAt;
  const exitAt = trade.closedAt ?? end;
  const nextBar = (at: number) => barTimes.find((time) => time > at) ?? at;
  const segments: PlanSegment[] = [];
  const entries = trade.steps.filter((step) => step.kind === 'fill' && step.role === 'entry').length;
  if (trade.entryPrice !== null) segments.push({ level: 'entry', from: entryAt, to: exitAt, price: trade.entryPrice, join: null, label: entries > 1 ? labels.entry(trade.entryPrice) : null, above: long, dotted: false, before: true });
  if (!plan) return segments;
  for (const level of ['stop', 'target'] as const) {
    const planned = plan[level];
    if (planned === null) continue;
    // The stop on the losing side, the target on the winning one: each tag away from the trade.
    const above = (level === 'target') === long;
    const moves = trade.steps.flatMap((step) => (step.kind === 'change' && step.role === level && step.change === 'price' && step.after !== null ? [step] : []));
    const undated = moves.find((move) => move.at === null);
    const dated = moves.filter((move) => move.at !== null).map((move) => ({ at: nextBar(move.at!), price: move.after! }));
    // A level ends where its order did: filled, or cancelled by Hermes (from the next bar), else with the trade.
    const ending = trade.steps.find((step) => (step.kind === 'fill' && step.role === level && !step.close) || (step.kind === 'change' && step.role === level && step.change === 'cancel' && step.at !== null));
    const endAt = !ending ? exitAt : ending.kind === 'fill' ? ending.at : nextBar(ending.at!);
    const firstDated = dated[0]?.at ?? endAt;
    if (undated) {
      segments.push({ level, from: plan.placedAt, to: firstDated, price: planned, join: null, label: labels.level(level, planned), above, dotted: true, before: true });
      segments.push({ level, from: plan.placedAt, to: firstDated, price: undated.after!, join: null, label: labels.undated(level, undated.after!), above, dotted: true, before: true });
    } else {
      segments.push({ level, from: plan.placedAt, to: firstDated, price: planned, join: null, label: labels.level(level, planned), above, dotted: false, before: true });
    }
    let price = undated?.after ?? planned;
    dated.forEach((move, i) => {
      segments.push({ level, from: move.at, to: dated[i + 1]?.at ?? endAt, price: move.price, join: price, label: labels.moved(move.price), above, dotted: false, before: false });
      price = move.price;
    });
  }
  return segments;
}
