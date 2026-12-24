import type { LabEquityPoint } from '../../../shared/lab.ts';
import type { TradeSummary } from '../../../shared/schemas.ts';
import { t } from '../../../shared/text.ts';
import { dash } from '../analysis/performance-pieces.tsx';

export type SessionCounter = (from: number, to: number) => number | null;

// The sessions from one time of a run to a later one: its bars closed after the first and up to the second, counted on
// its equity curve, which keeps a point at each bar's close from the run's start. Null outside that curve (not loaded
// yet, or behind the run's clock): a count it cannot make, never a guess.
// ponytail: a scan per count, fine for a few thousand bars by a few hundred trades; a binary search if runs grow longer.
export const sessionCounter =
  (equity: readonly LabEquityPoint[]): SessionCounter =>
  (from, to) =>
    equity.length === 0 || from < equity[0]!.time || to > equity.at(-1)!.time ? null : equity.filter((point) => point.time > from && point.time <= to).length;

// The sessions each closed trade was held, from its entry bar to its exit bar; null if one of them cannot be counted,
// rather than figures drawn from the others.
export function closedHolds(trades: readonly TradeSummary[], sessions: SessionCounter): number[] | null {
  const holds = trades.flatMap((trade) => (trade.closedAt === null ? [] : [sessions(trade.openedAt, trade.closedAt)]));
  return holds.includes(null) ? null : (holds as number[]);
}

// How a hold is counted, in the title of every figure that shows one.
export const HELD_HOW = 'In sessions, from the entry bar to the exit bar, counted on the run’s bars; an open trade, up to the clock. 0: out on its entry bar.';
export const MEAN_HELD_HOW = 'The mean of the closed trades, in sessions from the entry bar to the exit bar, counted on the run’s bars.';

// One decimal, for a mean of sessions.
export const tenths = (value: number) => Math.round(value * 10) / 10;
export const sessionsText = (count: number | null) => (count === null ? dash : t('{count} sessions', { count }));
