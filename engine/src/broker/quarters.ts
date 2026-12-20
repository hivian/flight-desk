import type { Bar, ChartSession, Period } from '../../../shared/schemas.ts';
import { DAY_MS, parisDay, parisMonday } from '../../../shared/time.ts';
import type { BrokerGateway } from './gateway.ts';

// IBKR has no bar of three, six or twelve months nor of two weeks: a quarter (3M), a half-year (6M) and a year (1Y) are
// made of their months, a fortnight (2W) of its weeks, each stamped with the first of them.
const monthOf = (time: number) => parisDay(time).slice(0, 7);
// The group of `months` months a time falls in, counted from January: quarters, halves or years of the calendar.
const monthsGroupOf = (months: number) => (time: number) => {
  const [year, month] = monthOf(time).split('-').map(Number) as [number, number];
  return year * (12 / months) + Math.floor((month - 1) / months);
};
export const quarterOf = monthsGroupOf(3);
// Weeks paired from a fixed Monday (5 January 1970), whatever the year: no short bar at a year's turn.
const FIRST_MONDAY_DAY = 4;
export const fortnightOf = (time: number) => Math.floor((Date.parse(parisMonday(time)) / DAY_MS - FIRST_MONDAY_DAY) / 14);

export type FoldedPeriod = '3M' | '6M' | '1Y' | '2W';
export const isFolded = (period: Period): period is FoldedPeriod => period in FOLDS;
// What each folded period is made of: the unit a bar of its base period stands for, and the group it falls in.
export const FOLDS: Record<FoldedPeriod, { base: Exclude<Period, FoldedPeriod>; unitOf: (time: number) => string; groupOf: (time: number) => number }> = {
  '3M': { base: '1M', unitOf: monthOf, groupOf: quarterOf },
  '6M': { base: '1M', unitOf: monthOf, groupOf: monthsGroupOf(6) },
  '1Y': { base: '1M', unitOf: monthOf, groupOf: monthsGroupOf(12) },
  '2W': { base: '1W', unitOf: parisMonday, groupOf: fortnightOf },
};

// Bars of the base period in time order, folded group by group.
export function foldBars(bars: readonly Bar[], period: FoldedPeriod): Bar[] {
  const { groupOf } = FOLDS[period];
  const folded: Bar[] = [];
  for (const bar of bars) {
    const last = folded.at(-1);
    if (!last || groupOf(last.time) !== groupOf(bar.time)) {
      folded.push({ ...bar });
      continue;
    }
    last.high = Math.max(last.high, bar.high);
    last.low = Math.min(last.low, bar.low);
    last.close = bar.close;
    last.volume += bar.volume;
  }
  return folded;
}

// The folded bar in progress as its base bars change: the ones already done read once, the current one live.
export function onFoldedBar(gateway: Pick<BrokerGateway, 'bars' | 'onBar'>, symbol: string, period: FoldedPeriod, listener: (bar: Bar) => void, session?: ChartSession): () => void {
  const { base, unitOf, groupOf } = FOLDS[period];
  const units = new Map<string, Bar>();
  void gateway
    .bars(symbol, base, undefined, session)
    .then((bars) => {
      for (const bar of bars) if (!units.has(unitOf(bar.time))) units.set(unitOf(bar.time), bar);
    })
    .catch(() => undefined);
  return gateway.onBar(
    symbol,
    base,
    (unit) => {
      units.set(unitOf(unit.time), unit);
      const group = groupOf(unit.time);
      const sofar = [...units.values()].filter((bar) => groupOf(bar.time) === group).sort((a, b) => a.time - b.time);
      listener(foldBars(sofar, period)[0]!);
    },
    session,
  );
}
