// A stock's swings, as a zigzag finds them: a high confirmed once the price has fallen back from it by the threshold,
// a low once it has risen from it by as much; each at its bar's very high or low. The analyst counts its waves on
// these, the market's turns, rather than turns read by eye off a list of bars.

export type SwingBar = { time: number; high: number; low: number };
export type Swing = { time: number; price: number; kind: 'high' | 'low'; confirmed: boolean };
type Turn = { timestamp: number; value: number };

// How far a turn of a wave count is moved to the bar that made it: this many bars either side, a week of days (a weekly
// turn is dated on its week's first day, its extreme often on the last).
const SNAP_BARS = 5;

// Swings at a threshold in percent, oldest first, alternating high and low; the last one, the extreme still running,
// is not confirmed yet. A bar that makes a new extreme extends the move, even when it also spans the threshold: which
// of its high and low came first is unknown, so a turn is only ever confirmed by a later bar, never two on one bar.
export function swingsOf(bars: readonly SwingBar[], thresholdPct: number): Swing[] {
  if (bars.length === 0 || !(thresholdPct > 0)) return [];
  const ratio = thresholdPct / 100;
  const swings: Swing[] = [];
  let high = { time: bars[0]!.time, price: bars[0]!.high };
  let low = { time: bars[0]!.time, price: bars[0]!.low };
  // Which way the move goes: null until the first threshold is crossed, the origin then the extreme before it.
  let rising: boolean | null = null;
  for (const bar of bars.slice(1)) {
    if (rising === null) {
      if (bar.high > high.price) high = { time: bar.time, price: bar.high };
      if (bar.low < low.price) low = { time: bar.time, price: bar.low };
      if (low.time < high.time && high.price >= low.price * (1 + ratio)) {
        swings.push({ ...low, kind: 'low', confirmed: true });
        rising = true;
      } else if (high.time < low.time && low.price <= high.price * (1 - ratio)) {
        swings.push({ ...high, kind: 'high', confirmed: true });
        rising = false;
      }
    } else if (rising) {
      if (bar.high > high.price) high = { time: bar.time, price: bar.high };
      else if (bar.low <= high.price * (1 - ratio)) {
        swings.push({ ...high, kind: 'high', confirmed: true });
        rising = false;
        low = { time: bar.time, price: bar.low };
      }
    } else if (bar.low < low.price) low = { time: bar.time, price: bar.low };
    else if (bar.high >= low.price * (1 + ratio)) {
      swings.push({ ...low, kind: 'low', confirmed: true });
      rising = true;
      high = { time: bar.time, price: bar.high };
    }
  }
  if (rising === true) swings.push({ ...high, kind: 'high', confirmed: false });
  if (rising === false) swings.push({ ...low, kind: 'low', confirmed: false });
  return swings;
}

// The degrees the analyst is given by default, the largest first: each the threshold at which the bars give about this
// many turns. Set by the count of turns, not by a fixed percent, they suit a stock listed for months as well as one
// listed for decades, a weekly unit as well as an hourly one.
export const SWING_DEGREES = [
  { name: 'large', turns: 6 },
  { name: 'medium', turns: 10 },
  { name: 'small', turns: 20 },
] as const;
const THRESHOLD_MIN = 0.1;
const THRESHOLD_MAX = 100;

// The smallest threshold, in percent and to a tenth, at which the bars give at most this many turns.
export function thresholdFor(bars: readonly SwingBar[], turns: number): number {
  let low = THRESHOLD_MIN;
  let high = THRESHOLD_MAX;
  if (swingsOf(bars, low).length <= turns) return low;
  while (high - low > 0.05) {
    const middle = (low + high) / 2;
    if (swingsOf(bars, middle).length <= turns) high = middle;
    else low = middle;
  }
  return Math.ceil(high * 10) / 10;
}

// A wave count's turns set on the bars that made them: a top on the highest high, a bottom on the lowest low, within a
// few bars of where the analyst put it, after the turn before and before the one after. A count drawn off a wick, or a
// bar early, is set on the market's turn before its rules are checked; a turn outside the bars (a target ahead) stays.
export function snapTurns(points: readonly Turn[], bars: readonly SwingBar[]): Turn[] {
  const snapped: Turn[] = [];
  for (const [i, point] of points.entries()) {
    const before = snapped[i - 1];
    const after = points[i + 1];
    const at = bars.findLastIndex((bar) => bar.time <= point.timestamp);
    const neighbour = points[i - 1] ?? after;
    if (at < 0 || point.timestamp > bars.at(-1)!.time || !neighbour) {
      snapped.push(point);
      continue;
    }
    const top = point.value > neighbour.value;
    const near = bars
      .slice(Math.max(0, at - SNAP_BARS), at + SNAP_BARS + 1)
      .filter((bar) => (!before || bar.time > before.timestamp) && (!after || bar.time < after.timestamp));
    const best = near.reduce<SwingBar | null>((a, b) => (!a ? b : top ? (b.high > a.high ? b : a) : b.low < a.low ? b : a), null);
    const moved = best ? { timestamp: best.time, value: top ? best.high : best.low } : point;
    // A turn that would no longer be a top above the turn before (or a bottom below it) stays as drawn: a count drawn on
    // a smaller unit than its bars, moved, would stop alternating.
    const turned = !before || (top ? moved.value > before.value : moved.value < before.value);
    snapped.push(turned ? moved : point);
  }
  return snapped;
}

// Each turn's place in bars from the first bar: a turn on a bar is at its index, one ahead of the last bar at a fraction
// past it, by the bars' usual spacing. Wave times are measured in these, so a weekend or a holiday is no time.
export function positionsOf(turns: readonly Turn[], bars: readonly SwingBar[]): number[] {
  const last = bars.at(-1);
  if (!last) return turns.map((turn) => turn.timestamp);
  const recent = bars.slice(-21);
  const gaps = recent.slice(1).map((bar, i) => bar.time - recent[i]!.time);
  const spacing = [...gaps].sort((a, b) => a - b)[Math.floor(gaps.length / 2)] || 1;
  return turns.map((turn) => (turn.timestamp > last.time ? bars.length - 1 + (turn.timestamp - last.time) / spacing : Math.max(0, bars.findLastIndex((bar) => bar.time <= turn.timestamp))));
}
