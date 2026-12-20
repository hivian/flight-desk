import { z } from 'zod';
import type { Check, ObservationBreach, ObservationReport, ObservationWindow, TradeSummary, LimitChangeRecord } from '../../../shared/schemas.ts';
import type { Db } from '../db/database.ts';
import { deskSetting } from '../db/desk-setting.ts';
import { mean } from '../../../shared/numbers.ts';
import { observationProgress } from '../../../shared/observation.ts';
import { DAY_MS, deskDay, deskTime } from '../../../shared/time.ts';

const KEY = 'observation';
const Stored = z.object({ since: z.number(), until: z.number() });

// The window of observation, one per account: while it runs the limits are measured and kept with each order, and none
// blocks it. The last one stays once over, for its report and Hermes' assessment.
export function createObservation(db: Db, now: () => number) {
  const setting = deskSetting(db, KEY, Stored);
  const last = (): ObservationWindow | null => setting.read();
  const save = setting.write;
  return {
    last,
    active(): ObservationWindow | null {
      const window = last();
      return window && now() >= window.since && now() < window.until ? window : null;
    },
    // From the start of its first day, in the desk's zone: the day it begins on counts whole.
    start(days: number): ObservationWindow {
      const since = deskTime(deskDay(now()));
      const window = { since, until: since + days * DAY_MS };
      save(window);
      return window;
    },
    // Ends it now: the report keeps the days it ran.
    stop(): void {
      const window = last();
      if (window && now() < window.until) save({ ...window, until: now() });
    },
  };
}
export type Observation = ReturnType<typeof createObservation>;

type ObservedOrder = { submittedAt: number; checks: Check[] };
type ObservedChange = { role: string; change: 'cancel' | 'price' | 'qty' | 'outside_rth_on' | 'outside_rth_off'; at: number; error: string | null };

// What the observation counts: an order sent over a limit, a stop moved or cancelled.
const breachesALimit = (order: ObservedOrder) => order.checks.some((c) => c.state === 'breached');
const isStopChange = (change: ObservedChange) => change.role === 'stop' && change.error === null;


export function observationReport(
  window: ObservationWindow,
  at: number,
  orders: readonly ObservedOrder[],
  changes: readonly ObservedChange[],
  limitChanges: readonly LimitChangeRecord[],
  trades: readonly TradeSummary[],
): ObservationReport {
  const within = (t: number) => t >= window.since && t < window.until;
  const sent = orders.filter((o) => within(o.submittedAt));
  const breaches = new Map<string, ObservationBreach>();
  for (const order of sent) {
    for (const check of order.checks.filter((c) => c.state === 'breached')) {
      const seen = breaches.get(check.kind);
      // The worst measure: the farthest from the limit, whichever side the limit holds.
      const worse = !seen || Math.abs(check.measured - check.limit) > Math.abs(seen.worst - seen.limit);
      breaches.set(check.kind, {
        kind: check.kind,
        orders: (seen?.orders ?? 0) + 1,
        worst: worse ? check.measured : seen.worst,
        limit: worse ? check.limit : seen.limit,
      });
    }
  }
  const risks = sent.flatMap((o) => o.checks.filter((c) => c.kind === 'TRADE_RISK_PCT' && Number.isFinite(c.measured)).map((c) => c.measured));
  const perDay = new Map<string, number>();
  for (const order of sent) perDay.set(deskDay(order.submittedAt), (perDay.get(deskDay(order.submittedAt)) ?? 0) + 1);
  const stopChanges = changes.filter((c) => isStopChange(c) && within(c.at));
  const closed = trades.filter((t) => t.closedAt !== null && t.pnl !== null && within(t.closedAt));
  const rs = closed.flatMap((t) => (t.r === null ? [] : [t.r]));
  const opened = trades.filter((t) => within(t.openedAt));
  return {
    window,
    ...observationProgress(window, at),
    orders: sent.length,
    ordersBreaching: sent.filter(breachesALimit).length,
    breaches: [...breaches.values()].sort((a, b) => b.orders - a.orders),
    riskPerTrade: { average: mean(risks), max: risks.length ? Math.max(...risks) : null },
    busiestDay: Math.max(0, ...perDay.values()),
    stopMoves: stopChanges.filter((c) => c.change === 'price').length,
    stopCancels: stopChanges.filter((c) => c.change === 'cancel').length,
    trades: {
      closed: closed.length,
      wins: closed.filter((t) => t.pnl! > 0).length,
      losses: closed.filter((t) => t.pnl! < 0).length,
      pnl: closed.reduce((sum, t) => sum + t.pnl!, 0),
      averageR: mean(rs),
      worstR: rs.length ? Math.min(...rs) : null,
    },
    undecided: opened.filter((t) => t.decision === null).length,
    limitChanges: limitChanges.filter((c) => within(c.at)),
  };
}
