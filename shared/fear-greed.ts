// The crypto Fear & Greed Index of alternative.me: the crypto market's mood each day since February 2018, from 0 (extreme
// fear) to 100 (extreme greed), from bitcoin's volatility and volume, social media, dominance and searches.

// One day's index: the day (its midnight UTC) and the value.
export type FearGreedPoint = { time: number; value: number };

// Each bar's index at its close: the last day published before the next bar starts, the latest for the last bar; none
// before the index's first day. Points and bars oldest first.
export function fearGreedAt(points: readonly FearGreedPoint[], bars: readonly { timestamp: number }[]): (number | null)[] {
  let last = -1;
  return bars.map((_, i) => {
    const end = bars[i + 1]?.timestamp ?? Number.POSITIVE_INFINITY;
    while (last + 1 < points.length && points[last + 1]!.time < end) last++;
    return last >= 0 ? points[last]!.value : null;
  });
}
