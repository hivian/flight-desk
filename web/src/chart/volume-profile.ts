import type { Chart, Indicator } from 'klinecharts';
import { isLineHidden, readExtend } from './indicator-extend.ts';
import { volumeProfile } from '../../../shared/indicator-math.ts';

// The volume profile as drawn, apart from klinecharts' canvas: the drawing and the double click share it.
type ProfileIndicator = Pick<Indicator, 'calcParams' | 'extendData'>;
type ProfileChart = Pick<Chart, 'getVisibleRange' | 'getDataList'>;

// The volume profile of the candles on screen, and the width of a bar at each row once drawn in a pane this wide. Its
// lines are the buyers, the sellers and the POC; its params the rows, the value area and the width, in %.
export function profileOn(chart: ProfileChart, indicator: ProfileIndicator, paneWidth: number) {
  const [rows, valueArea, width] = indicator.calcParams as [number, number, number];
  const { from, to } = chart.getVisibleRange();
  const profile = volumeProfile(chart.getDataList().slice(from, to), rows, valueArea / 100);
  if (!profile) return null;
  const extend = readExtend(indicator);
  const shown = (line: number) => !isLineHidden(extend, line);
  const most = Math.max(...profile.up.map((u, r) => u + profile.down[r]!));
  const room = (paneWidth * width) / 100;
  const widths = (r: number) => ({
    bought: shown(0) ? (profile.up[r]! / most) * room : 0,
    sold: shown(1) ? (profile.down[r]! / most) * room : 0,
  });
  return { profile, widths, pocShown: shown(2) };
}

const ROW_GAP = 1;

// How tall a row is drawn in the room its prices take, in pixels: a gap between the rows only where they can spare it.
// On thin rows that gap, or a floor of one pixel that made them overlap, drew stripes across the profile.
export const rowHeight = (room: number) => (room > 3 * ROW_GAP ? room - ROW_GAP : room);

// Whether a double click at this x and price lands on the volume profile: one of its bars, or its POC's row.
export function hitsVolumeProfile(chart: ProfileChart, indicator: ProfileIndicator, x: number, price: number, paneWidth: number): boolean {
  const drawn = profileOn(chart, indicator, paneWidth);
  if (!drawn) return false;
  const { profile, widths, pocShown } = drawn;
  const row = Math.floor((price - profile.low) / profile.step);
  if (row < 0 || row >= profile.up.length) return false;
  const { bought, sold } = widths(row);
  return x >= paneWidth - bought - sold || (pocShown && row === profile.poc);
}
