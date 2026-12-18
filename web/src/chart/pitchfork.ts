import type { Coordinate } from 'klinecharts';

// Andrews' pitchfork and its Schiff variants, on three points: the pivot (1), then the two swings (2, 3) the median
// aims between. The median runs from its start through the middle of 2 and 3 to the pane's edge; the tines run
// through 2 and 3, parallel to it. Andrews starts the median at the pivot; Schiff halfway between the pivot and the
// second point, in time and in price; modified Schiff at the pivot's time, halfway in price.
export const PITCHFORK_TOOLS = ['pitchfork', 'schiffPitchfork', 'modifiedSchiffPitchfork'] as const;
export type PitchforkTool = (typeof PITCHFORK_TOOLS)[number];

export type PitchforkLines = { median: [Coordinate, Coordinate]; tines: [Coordinate, Coordinate][] };

const midpoint = (a: Coordinate, b: Coordinate): Coordinate => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

export function medianStart(tool: PitchforkTool, pivot: Coordinate, second: Coordinate): Coordinate {
  if (tool === 'schiffPitchfork') return midpoint(pivot, second);
  if (tool === 'modifiedSchiffPitchfork') return { x: pivot.x, y: (pivot.y + second.y) / 2 };
  return pivot;
}

// The three lines in the pane's pixels, run to its right edge (`right`), or to its left one when the fork points
// left. A median standing vertical runs nowhere: null.
export function pitchforkLines(tool: PitchforkTool, [pivot, second, third]: readonly Coordinate[], right: number): PitchforkLines | null {
  if (!pivot || !second || !third) return null;
  const start = medianStart(tool, pivot, second);
  const middle = midpoint(second, third);
  const dx = middle.x - start.x;
  if (dx === 0) return null;
  const slope = (middle.y - start.y) / dx;
  const edge = dx > 0 ? right : 0;
  const through = (from: Coordinate): [Coordinate, Coordinate] => [from, { x: edge, y: from.y + (edge - from.x) * slope }];
  return { median: through(start), tines: [through(second), through(third)] };
}
