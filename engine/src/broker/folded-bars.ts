import { PERIODS, type Bar, type ChartSession, type Period, type Preset } from '../../../shared/schemas.ts';
import { minutesOf, partsOf } from '../../../shared/periods.ts';
import { DAY_MS, deskDay, deskMonday, zonedParts } from '../../../shared/time.ts';
import type { BrokerGateway } from './gateway.ts';

// The intervals a source has no bars of, made of its shorter ones: a quarter of its months, a fortnight of its weeks,
// three days of its days, 45 minutes of its quarters of an hour. Each is stamped with the first bar in it.
// `unitOf` names the base bar a time belongs to, `groupOf` the bar made of them.
export type Fold = { base: Preset; unitOf: (time: number) => string | number; groupOf: (time: number) => number };
// A market's day: its zone, the minute its regular session opens, and whether it trades at weekends.
export type MarketDay = { zone: string; open: number; weekends?: boolean };

// The longest intraday base: every session opens on a half hour, so its bars start with the session.
const LONGEST_BASE = 30;
const INTRADAY_BASES = PERIODS.filter((p) => minutesOf(p) <= LONGEST_BASE);
// More than the bars of a day, whatever their length: one day's groups never reach the next one's.
const GROUPS_A_DAY = 2880;
// Weeks counted from a fixed Monday (5 January 1970), whatever the year: no short bar at a year's turn.
const FIRST_MONDAY_DAY = 4;
const daysSinceMonday = (time: number) => Math.floor(time / DAY_MS) - FIRST_MONDAY_DAY;
const monthOf = (time: number) => deskDay(time).slice(0, 7);

export function foldOf(period: Period, { zone, open, weekends }: MarketDay = { zone: 'UTC', open: 0 }): Fold {
  const { count, unit } = partsOf(period);
  if (unit === 'M' || unit === 'Y') {
    const months = unit === 'Y' ? count * 12 : count;
    return {
      base: '1M',
      unitOf: monthOf,
      groupOf: (time) => {
        const [year, month] = monthOf(time).split('-').map(Number) as [number, number];
        return Math.floor((year * 12 + month - 1) / months);
      },
    };
  }
  if (unit === 'W') return { base: '1W', unitOf: deskMonday, groupOf: (time) => Math.floor(daysSinceMonday(Date.parse(deskMonday(time))) / (7 * count)) };
  if (unit === 'D') {
    // Days of trading: a weekend takes no place in the count, a holiday keeps its own.
    const dayOf = (time: number) => {
      const day = daysSinceMonday(time);
      return weekends ? day : Math.floor(day / 7) * 5 + Math.min(((day % 7) + 7) % 7, 4);
    };
    return { base: '1D', unitOf: daysSinceMonday, groupOf: (time) => Math.floor(dayOf(time) / count) };
  }
  // Counted from the opening bell of each day, back before it for the pre-market: the session's first bar is a whole one.
  const minutes = minutesOf(period);
  return {
    base: INTRADAY_BASES.findLast((p) => minutes % minutesOf(p) === 0)!,
    unitOf: (time) => time,
    groupOf: (time) => {
      const { year, month, day, hour, minute } = zonedParts(time, zone);
      return (Date.UTC(year, month - 1, day) / DAY_MS) * GROUPS_A_DAY + Math.floor((hour * 60 + minute - open) / minutes);
    },
  };
}

// Bars of the base interval in time order, folded group by group.
export function foldBars(bars: readonly Bar[], { groupOf }: Fold): Bar[] {
  const folded: Bar[] = [];
  let group: number | null = null;
  for (const bar of bars) {
    const last = folded.at(-1);
    const next = groupOf(bar.time);
    if (!last || group !== next) {
      folded.push({ ...bar });
      group = next;
      continue;
    }
    last.high = Math.max(last.high, bar.high);
    last.low = Math.min(last.low, bar.low);
    last.close = bar.close;
    last.volume += bar.volume;
  }
  return folded;
}

// A page of them, ending before `to`. A page of base bars may start in the middle of a group: its first bar is left to
// the page before, which holds it whole, unless it is all there is.
export async function foldedPage(gateway: Pick<BrokerGateway, 'bars'>, symbol: string, fold: Fold, to?: number, session?: ChartSession): Promise<Bar[]> {
  const bars = await gateway.bars(symbol, fold.base, to, session);
  const folded = foldBars(to === undefined ? bars : bars.filter((bar) => fold.groupOf(bar.time) < fold.groupOf(to)), fold);
  return folded.length > 1 ? folded.slice(1) : folded;
}

// The folded bar in progress as its base bars change: the ones already done read once, the current one live.
export function onFoldedBar(gateway: Pick<BrokerGateway, 'bars' | 'onBar'>, symbol: string, fold: Fold, listener: (bar: Bar) => void, session?: ChartSession): () => void {
  const { base, unitOf, groupOf } = fold;
  const units = new Map<string | number, { bar: Bar; group: number }>();
  void gateway
    .bars(symbol, base, undefined, session)
    .then((bars) => {
      for (const bar of bars) if (!units.has(unitOf(bar.time))) units.set(unitOf(bar.time), { bar, group: groupOf(bar.time) });
    })
    .catch(() => undefined);
  return gateway.onBar(
    symbol,
    base,
    (unit) => {
      const group = groupOf(unit.time);
      units.set(unitOf(unit.time), { bar: unit, group });
      const sofar = [...units.values()].filter((each) => each.group === group).map(({ bar }) => bar).sort((a, b) => a.time - b.time);
      listener(foldBars(sofar, fold)[0]!);
    },
    session,
  );
}
