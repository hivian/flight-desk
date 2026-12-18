import type { Bar, ChartSession, Period } from '../../../shared/schemas.ts';
import { DAY_MS, parisDay, parisMonday } from '../../../shared/time.ts';
import type { BrokerGateway } from './gateway.ts';

// IBKR has no bar of three months nor of two weeks: a quarter (3M) is made of its months, a fortnight (2W) of its
// weeks, each stamped with the first of them.
const monthOf = (time: number) => parisDay(time).slice(0, 7);
export const quarterOf = (time: number) => {
  const [year, month] = monthOf(time).split('-').map(Number) as [number, number];
  return year * 4 + Math.floor((month - 1) / 3);
};
// Weeks paired from a fixed Monday (5 January 1970), whatever the year: no short bar at a year's turn.
const FIRST_MONDAY_DAY = 4;
export const fortnightOf = (time: number) => Math.floor((Date.parse(parisMonday(time)) / DAY_MS - FIRST_MONDAY_DAY) / 14);

export type FoldedPeriod = '3M' | '2W';
// What each folded period is made of: the unit a bar of its base period stands for, and the group it falls in.
export const FOLDS: Record<FoldedPeriod, { base: Exclude<Period, FoldedPeriod>; unitOf: (time: number) => string; groupOf: (time: number) => number }> = {
  '3M': { base: '1M', unitOf: monthOf, groupOf: quarterOf },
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
