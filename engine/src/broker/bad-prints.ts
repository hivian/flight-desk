import type { Bar } from '../../../shared/schemas.ts';

// IBKR's long crypto bars sometimes carry a price no trade was made at: on 3 December 2026 its hourly BTC bar of 22:01
// (the one after its daily break) went down to 7,919.75 while every one-minute bar of that hour, its trades and its
// bid and ask, stayed above 51,900. Such a wick stands alone: neither the bar's body nor the bars beside it come near.
// A wick reaching past both its neighbours and its body by more than SPIKE times the usual range of the bars around is
// brought back to the usual wick; a real move is met by the next bar, or moves the body, and stays. The bar in progress
// has no next bar yet: only a wick past LONE_SPIKE usual ranges is cut there (the 7,919.75 was 40 of them, the sharpest
// real hour of the same weeks 5).
// ponytail: an isolated real spike shorter than a bar, past 3 usual ranges, is cut too; confirm with IBKR's MIDPOINT
// bars of the same span if that ever matters.
const SPIKE = 3;
const LONE_SPIKE = 10;
const AROUND = 20;

const median = (values: number[]) => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
};

// The bar with its lone wicks brought back, read against the bars around it (`next` absent for the bar in progress).
function cleaned(bar: Bar, around: readonly Bar[], previous: Bar | undefined, next: Bar | undefined): Bar {
  const usual = median(around.map((each) => each.high - each.low));
  if (usual <= 0) return bar;
  const top = Math.max(bar.open, bar.close);
  const bottom = Math.min(bar.open, bar.close);
  const neighbours = [previous, next].filter((each): each is Bar => each !== undefined);
  const highRef = Math.max(top, ...neighbours.map((each) => each.high));
  const lowRef = Math.min(bottom, ...neighbours.map((each) => each.low));
  const limit = (next ? SPIKE : LONE_SPIKE) * usual;
  const upper = bar.high - highRef > limit;
  const lower = lowRef - bar.low > limit;
  if (!upper && !lower) return bar;
  return {
    ...bar,
    high: upper ? top + Math.min(bar.high - top, median(around.map((each) => each.high - Math.max(each.open, each.close)))) : bar.high,
    low: lower ? bottom - Math.min(bottom - bar.low, median(around.map((each) => Math.min(each.open, each.close) - each.low))) : bar.low,
  };
}

const aroundOf = (bars: readonly Bar[], at: number) => [...bars.slice(Math.max(0, at - AROUND), at), ...bars.slice(at + 1, at + 1 + AROUND)];

// A page of bars, in time order, its lone wicks brought back.
export function withoutBadPrints(bars: readonly Bar[]): Bar[] {
  return bars.map((bar, at) => cleaned(bar, aroundOf(bars, at), bars[at - 1], bars[at + 1]));
}

// The bar in progress, read against the bars before it: no next bar yet to meet a wick.
export function liveWithoutBadPrints(before: readonly Bar[], bar: Bar): Bar {
  return cleaned(bar, before.slice(-AROUND), before.at(-1), undefined);
}
