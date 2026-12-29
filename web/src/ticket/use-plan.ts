import { useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { distanceInView, flipSide, planAt, type Plan, type PlanDistance, type TickRule } from '../../../shared/risk.ts';
import { Side } from '../../../shared/schemas.ts';
import type { Span } from '../chart/price-axis.ts';

// Where a new plan's stop and target go when the chart shows no room to measure them from.
const NEW_PLAN_DISTANCE: PlanDistance = { stopPct: 1.5, targetPct: 3.5 };
const STORAGE_KEY = 'flight-desk:trade-tools';
// Until 29 Dec. 2026 a tool taken off left its levels here: read again, they would all come back. Dropped unread.
const FORMER_KEY = 'flight-desk:plans';
const Plans = z.record(z.string(), z.object({ side: Side, entry: z.number(), stop: z.number(), target: z.number(), shares: z.number().int().positive().optional() }));
// A plan and, typed over the risk or frozen by a move, the number of shares that sizes it.
export type PlanState = Plan & { shares?: number };

// The plans posed, by stock, kept in this browser: each chart finds its own again, after another one or a reload.
function loadPlans(): Record<string, PlanState> {
  try {
    localStorage.removeItem(FORMER_KEY);
    const parsed = Plans.safeParse(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}'));
    return parsed.success ? parsed.data : {};
  } catch {
    return {};
  }
}

// The plan of the stock on screen, among those posed on each: posed from the last price, flipped, moved, taken off for
// good; none changed while an order is sending (`sending`: its stock). `pending`: an order left unconfirmed by a reload,
// its plan back on its chart. `kept`: across reloads, in this browser; a phone's last as long as the page, and never
// touch the desk's.
export function usePlan(symbol: string | null, pending: { symbol: string; plan: PlanState } | null, sending: string | null, kept = true) {
  const [plans, setPlans] = useState<Record<string, PlanState>>(() => ({ ...(kept ? loadPlans() : {}), ...(pending ? { [pending.symbol]: pending.plan } : {}) }));
  // Only what changed here is written: another tab of the desk may have posed or taken off the tool of another stock.
  const written = useRef<Record<string, PlanState>>({});
  useEffect(() => {
    if (!kept) return;
    const stored = loadPlans();
    for (const each of new Set([...Object.keys(written.current), ...Object.keys(plans)])) {
      const next = plans[each];
      if (next === written.current[each]) continue;
      if (next) stored[each] = next;
      else delete stored[each];
    }
    written.current = plans;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(stored));
    } catch {
      // Blocked storage: the plans last until the page closes.
    }
  }, [plans]);
  const sendingNow = useRef(sending);
  sendingNow.current = sending;
  const put = (target: string, next: PlanState | null) => setPlans(({ [target]: _before, ...others }) => (next ? { ...others, [target]: next } : others));
  const plan = symbol === null ? null : (plans[symbol] ?? null);
  // The plan given, or made from the one in place: two changes in a row (a plan put back, then its size) each start
  // from what the one before left, not from the render they were made in.
  const edit = (next: PlanState | null | ((current: PlanState | null) => PlanState | null)) => {
    if (sending !== null || symbol === null) return;
    setPlans(({ [symbol]: current, ...others }) => {
      const made = typeof next === 'function' ? next(current ?? null) : next;
      return made ? { ...others, [symbol]: made } : others;
    });
  };
  return {
    plan,
    edit,
    // The plan of a named stock, on screen or not yet: one brought up with its plan (by voice, from the lab) gets it
    // before the page has drawn its chart.
    editFor: (target: string, next: PlanState) => {
      if (sending === null) put(target, next);
    },
    of: (target: string) => plans[target] ?? null,
    // The plan of a stock put back as it was, or taken off it: whether it was, never under an order of its own being sent.
    // Called to undo, maybe long after: the order being sent now is what counts, not the one of then.
    restore: (target: string, before: PlanState | null) => {
      if (sendingNow.current === target) return false;
      put(target, before);
      return true;
    },
    // From the last price, its stop and target within the prices the chart shows.
    create: (side: Side, lastPrice: number, inView: Span | null, tickOf: TickRule) =>
      edit(planAt(lastPrice, side, distanceInView(inView, lastPrice, side) ?? NEW_PLAN_DISTANCE, tickOf)),
    // Turned, the plan keeps the shares that sized it.
    flip: (side: Side, tickOf: TickRule) => plan && edit({ ...flipSide(plan, side, NEW_PLAN_DISTANCE, tickOf), ...(plan.shares === undefined ? {} : { shares: plan.shares }) }),
  };
}
