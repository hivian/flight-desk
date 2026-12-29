import { useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { DEFAULT_RISK_PCT, distanceInView, flipSide, NO_RISK, planAt, RISK_BAR, type Plan, type PlanDistance, type TickRule } from '../../../shared/risk.ts';
import { OrderType, Side, TEXT_LENGTH, type OrderRequest } from '../../../shared/schemas.ts';
import type { Span } from '../chart/price-axis.ts';

// Where a new plan's stop and target go when the chart shows no room to measure them from.
const NEW_PLAN_DISTANCE: PlanDistance = { stopPct: 1.5, targetPct: 3.5 };
const STORAGE_KEY = 'flight-desk:trade-tools';
// Until 29 Dec. 2026 a tool taken off left its levels here: read again, they would all come back. Dropped unread.
const FORMER_KEY = 'flight-desk:plans';

// A plan and, typed over the risk or frozen by a move, the number of shares that sizes it.
export type PlanState = Plan & { shares?: number };
// Hermes' reasons for a plan of his, written with its order, and the side they argue for.
const words = z.string().trim().transform((text) => text.slice(0, TEXT_LENGTH.max));
const Reasons = z.object({ side: Side, thesis: words.refine((text) => text.length >= TEXT_LENGTH.min), invalidation: words });
type Reasons = z.infer<typeof Reasons>;
// The trade tool of a stock: its plan, how its order is sent and sized, and Hermes' reasons when the plan is his. One
// thing, kept, taken off and put back whole. And what a move did by itself, never what the trader chose, so that undoing
// the move undoes that too: a limit because its entry was dragged off the market, shares frozen at their number.
export type TradeTool = { plan: PlanState; orderType: OrderType; riskPct: number; reasons: Reasons | null; offMarket?: boolean; frozen?: boolean };
// A tool just posed.
const NEW_ORDER = { orderType: 'MKT', riskPct: DEFAULT_RISK_PCT, reasons: null } as const satisfies Omit<TradeTool, 'plan'>;

// The tool of an order as it was sent: its type, its shares, and the reasons it carried.
export const toolOf = ({ side, entry, stop, target, qty, orderType, decision }: OrderRequest): TradeTool => ({
  plan: { side, entry, stop, target, shares: qty },
  orderType,
  riskPct: DEFAULT_RISK_PCT,
  reasons: decision?.thesis ? { side, thesis: decision.thesis, invalidation: decision.invalidation ?? '' } : null,
});

// A move undone: its levels as before, and what it did by itself; the order type and the size chosen since stay.
// `closed`: the tool as its settings closed, when the move was made there. Its size since then is the one set there, and
// goes back with it.
export const levelsBack = (now: TradeTool | null, before: TradeTool, closed: TradeTool | null = null): TradeTool => {
  if (!now) return before;
  const sizedThere = closed !== null && now.plan.shares === closed.plan.shares && now.riskPct === closed.riskPct;
  // Frozen at another number since: by this move, or on a risk chosen after it. Either way the risk sizes the order again.
  const since = now.frozen && now.plan.shares !== before.plan.shares ? undefined : now.plan.shares;
  return {
    ...now,
    plan: { ...before.plan, shares: sizedThere ? before.plan.shares : since },
    orderType: now.offMarket && before.orderType === 'MKT' ? 'MKT' : now.orderType,
    offMarket: now.offMarket && before.offMarket,
    frozen: (sizedThere || now.frozen) && before.frozen,
  };
};

// A tool read back from the browser. Without its levels it is none; a doubtful value among the others falls back alone.
// No type, as before 29 Dec. 2026, or an unknown one: a limit at its entry, which waits for its price, never the market.
const KeptTool = z
  .object({
    side: Side,
    entry: z.number(),
    stop: z.number(),
    target: z.number(),
    shares: z.number().int().nonnegative().optional().catch(undefined),
    orderType: OrderType.exclude(['STPLMT']).catch('LMT'),
    riskPct: z.number().min(NO_RISK).max(RISK_BAR.max).catch(DEFAULT_RISK_PCT),
    reasons: Reasons.nullable().catch(null),
  })
  .transform(({ orderType, riskPct, reasons, ...plan }): TradeTool => ({ plan, orderType, riskPct, reasons }));

// What this browser holds by stock, each still to be checked.
function stored(): Record<string, unknown> {
  try {
    localStorage.removeItem(FORMER_KEY);
    return z.record(z.string(), z.unknown()).catch({}).parse(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}'));
  } catch {
    return {};
  }
}

// The tools posed, by stock, kept in this browser: each chart finds its own again, after another one or a reload.
const loadTools = (): Record<string, TradeTool> =>
  Object.fromEntries(
    Object.entries(stored()).flatMap(([symbol, each]) => {
      const tool = KeptTool.safeParse(each);
      return tool.success ? [[symbol, tool.data]] : [];
    }),
  );

// The trade tool of the stock on screen, among those posed on each: posed from the last price, flipped, moved, taken off
// for good; none changed while an order is sending (`sending`: its stock). `pending`: an order left unconfirmed by a
// reload, its tool back on its chart. `kept`: across reloads, in this browser; a phone's last as long as the page, and
// never touch the desk's.
export function usePlan(symbol: string | null, pending: { symbol: string; tool: TradeTool } | null, sending: string | null, kept = true) {
  const [loaded] = useState(() => (kept ? loadTools() : {}));
  const [tools, setTools] = useState(pending ? { ...loaded, [pending.symbol]: pending.tool } : loaded);
  // Only what changed here is written: another tab of the desk may have posed or taken off the tool of another stock.
  const written = useRef(loaded);
  useEffect(() => {
    if (!kept) return;
    const next = stored();
    for (const each of new Set([...Object.keys(written.current), ...Object.keys(tools)])) {
      const tool = tools[each];
      if (tool === written.current[each]) continue;
      if (tool) {
        const { plan, ...order } = tool;
        next[each] = { ...plan, ...order };
      } else delete next[each];
    }
    written.current = tools;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Blocked storage: the tools last until the page closes.
    }
  }, [tools]);
  const sendingNow = useRef(sending);
  sendingNow.current = sending;
  // The tool given, or made from the one in place: two changes in a row (a plan put back, then its size) each start from
  // what the one before left, not from the render they were made in.
  const put = (target: string, next: TradeTool | null | ((now: TradeTool | null) => TradeTool | null)) =>
    setTools(({ [target]: now, ...others }) => {
      const made = typeof next === 'function' ? next(now ?? null) : next;
      return made ? { ...others, [target]: made } : others;
    });
  const { plan, reasons, ...order } = (symbol === null ? null : tools[symbol]) ?? { plan: null, ...NEW_ORDER };
  // The plan moved, turned or sized: how its order goes stays with it.
  const edit = (next: PlanState | null | ((current: PlanState | null) => PlanState | null)) => {
    if (sending !== null || symbol === null) return;
    put(symbol, (now) => {
      const made = typeof next === 'function' ? next(now?.plan ?? null) : next;
      return made && { ...NEW_ORDER, ...now, plan: made };
    });
  };
  return {
    plan,
    ...order,
    // Turned the other way, the plan goes without them: they argued for the opposite.
    reasons: reasons?.side === plan?.side ? reasons : null,
    edit,
    // How the order of the plan in place is sent and sized. A type is the trader's choice, unless said to come from a move.
    set: (change: Partial<Omit<TradeTool, 'plan' | 'reasons'>>) => {
      if (sending === null && symbol !== null) put(symbol, (now) => now && { ...now, ...(change.orderType && { offMarket: false }), ...change });
    },
    // The tool of a named stock, on screen or not yet: one brought up with its plan (by voice, from the lab) gets it
    // before the page has drawn its chart.
    pose: (target: string, tool: TradeTool) => {
      if (sending === null) put(target, tool);
    },
    of: (target: string) => tools[target] ?? null,
    // Hermes' reasons let go, of a stock's plan or of every one, once its order has left or its ticket is closed; never
    // under an order still being sent, which may come back refused.
    dropReasons: (target?: string) =>
      setTools((current) => {
        const argued = Object.entries(current).filter(([each, tool]) => tool.reasons && each !== sending && (target === undefined || each === target));
        return argued.length === 0 ? current : { ...current, ...Object.fromEntries(argued.map(([each, tool]) => [each, { ...tool, reasons: null }])) };
      }),
    // The tool of a stock put back as it was, or taken off it: whether it was, never under an order of its own being sent.
    // Called to undo, maybe long after: the order being sent now is what counts, not the one of then.
    restore: (target: string, before: Parameters<typeof put>[1]) => {
      if (sendingNow.current === target) return false;
      put(target, before);
      return true;
    },
    // From the last price, its stop and target within the prices the chart shows; nothing of the one before.
    create: (side: Side, lastPrice: number, inView: Span | null, tickOf: TickRule) => {
      if (sending !== null || symbol === null) return;
      put(symbol, { plan: planAt(lastPrice, side, distanceInView(inView, lastPrice, side) ?? NEW_PLAN_DISTANCE, tickOf), ...NEW_ORDER });
    },
    // Turned, the plan keeps the shares that sized it.
    flip: (side: Side, tickOf: TickRule) => plan && edit({ ...flipSide(plan, side, NEW_PLAN_DISTANCE, tickOf), ...(plan.shares === undefined ? {} : { shares: plan.shares }) }),
  };
}
