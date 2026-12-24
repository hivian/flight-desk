import type * as KLineCharts from 'klinecharts';
import type { OverlayTemplate } from 'klinecharts';
import { describe, expect, it, vi } from 'vitest';
import type { Tokens } from '../tokens.ts';

// KLineChart reads the browser's user agent as it loads: a window is enough. The overlay's template is caught as it
// registers, and asked for its figures with a chart the test makes.
const registered = vi.hoisted(() => {
  (globalThis as { window?: unknown }).window ??= { navigator: { userAgent: 'node' } };
  return new Map<string, OverlayTemplate>();
});
vi.mock('klinecharts', async (importOriginal) => {
  const real = await importOriginal<typeof KLineCharts>();
  return { ...real, registerOverlay: (template: OverlayTemplate) => registered.set(template.name, template) };
});
const { AXIS_TAGS_OVERLAY, coveredTicks, registerAxisTagsOverlay, stackTags } = await import('./axis-tags.ts');
const { ACCOUNT_LINE_OVERLAY } = await import('./account-lines.ts');
const { CANDLE_PANE, TAG_TICK } = await import('./theme.ts');

// A tag 16 px high and a gap of 1: tags 17 px apart at least.
const PITCH = 17;
const [TOP, BOTTOM] = [8, 392];

const overlaps = (centres: number[]) => {
  const sorted = [...centres].sort((a, b) => a - b);
  return sorted.some((y, i) => i > 0 && y - sorted[i - 1]! < PITCH);
};
const moved = (from: readonly number[], to: readonly number[]) => from.reduce((sum, y, i) => sum + Math.abs(to[i]! - y), 0);

// The least total move over every placement on whole pixels, in order, apart and inside, by trying them all: the
// problem's constraints are differences of two heights, so a whole-pixel problem has a whole-pixel best.
function leastMove(ys: readonly number[], top: number, bottom: number): number {
  const order = ys.map((_, i) => i).sort((a, b) => ys[a]! - ys[b]!);
  let best = Infinity;
  const place = (rank: number, from: number, sum: number) => {
    if (sum >= best) return;
    if (rank === order.length) return void (best = sum);
    for (let y = from; y <= bottom - (order.length - 1 - rank) * PITCH; y++) place(rank + 1, y + PITCH, sum + Math.abs(y - ys[order[rank]!]!));
  };
  place(0, top, 0);
  return best;
}

let seed = 7;
const random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;

describe('stacking the tags of an axis', () => {
  it('leaves tags apart where they are', () => {
    expect(stackTags([40, 100, 300], PITCH, TOP, BOTTOM)).toEqual([40, 100, 300]);
    expect(stackTags([], PITCH, TOP, BOTTOM)).toEqual([]);
  });

  it('pushes two overlapping tags apart by half the overlap each, in their order', () => {
    // 4 px apart, 13 px short: one 6 up, the other 7 down (a whole pixel each).
    const [a, b] = stackTags([100, 104], PITCH, TOP, BOTTOM);
    expect(b! - a!).toBe(PITCH);
    expect(Math.abs(a! - 100 + (b! - 104))).toBeLessThanOrEqual(1);
    // Given in any order, each keeps its own value's side.
    expect(stackTags([104, 100], PITCH, TOP, BOTTOM)).toEqual([b, a]);
  });

  it('keeps three tags on one level about the middle one, which stays put', () => {
    expect(stackTags([200, 200, 200], PITCH, TOP, BOTTOM)).toEqual([183, 200, 217]);
  });

  it('moves the fewest pixels in all: a tag between two neighbours is not pushed when one of them can give way', () => {
    // A lone tag 10 px over two on one level: the pair splits about its own level, the lone one moves only what is left.
    const ys = [190, 200, 200];
    const centres = stackTags(ys, PITCH, TOP, BOTTOM);
    expect(overlaps(centres)).toBe(false);
    expect(moved(ys, centres)).toBe(leastMove(ys, TOP, BOTTOM));
  });

  it('finds the least total move, in order and without overlap, on random axes', () => {
    for (let run = 0; run < 400; run++) {
      const count = 1 + Math.floor(random() * 5);
      const [top, bottom] = [8, 8 + 40 + Math.floor(random() * 120)];
      if ((count - 1) * PITCH > bottom - top) continue;
      const ys = Array.from({ length: count }, () => Math.floor(top - 20 + random() * (bottom - top + 40)));
      const centres = stackTags(ys, PITCH, top, bottom);
      const order = ys.map((_, i) => i).sort((a, b) => ys[a]! - ys[b]! || a - b);
      for (let i = 1; i < order.length; i++) expect(centres[order[i]!]! - centres[order[i - 1]!]!).toBeGreaterThanOrEqual(PITCH);
      for (const centre of centres) {
        expect(centre).toBeGreaterThanOrEqual(top);
        expect(centre).toBeLessThanOrEqual(bottom);
        expect(Number.isInteger(centre)).toBe(true);
      }
      expect(moved(ys, centres), `${ys.join()} in [${top}, ${bottom}]`).toBe(leastMove(ys, top, bottom));
    }
  });

  it('keeps every tag inside the pane: one at an edge pushes its neighbour inwards', () => {
    expect(stackTags([2, 5], PITCH, TOP, BOTTOM)).toEqual([TOP, TOP + PITCH]);
    expect(stackTags([399, 395], PITCH, TOP, BOTTOM)).toEqual([BOTTOM, BOTTOM - PITCH]);
  });

  it('keeps two values a fraction of a pixel apart in their order', () => {
    expect(stackTags([200.4, 200.3], PITCH, TOP, BOTTOM)).toEqual([209, 192]);
  });

  it('shares a pane too short for its tags evenly, in order, inside it', () => {
    const centres = stackTags([30, 20, 25, 22], PITCH, 8, 44);
    expect([...centres].sort((a, b) => a - b)).toEqual([8, 20, 32, 44]);
    expect(centres[0]).toBe(44);
    expect(centres[1]).toBe(8);
  });

  it('never jumps: a tag moved by a pixel, past none, moves none by more than a pixel', () => {
    for (let run = 0; run < 400; run++) {
      // Even heights, a pixel up or down: no two values cross, which would rightly swap their tags.
      const ys = Array.from({ length: 2 + Math.floor(random() * 5) }, () => 2 * Math.floor(30 + random() * 60));
      const before = stackTags(ys, PITCH, TOP, BOTTOM);
      const which = Math.floor(random() * ys.length);
      const step = random() < 0.5 ? 1 : -1;
      if (ys.some((y, i) => i !== which && y === ys[which])) continue;
      const after = stackTags(ys.map((y, i) => (i === which ? y + step : y)), PITCH, TOP, BOTTOM);
      for (let i = 0; i < ys.length; i++) expect(Math.abs(after[i]! - before[i]!), `${ys.join()} ${step} at ${which}`).toBeLessThanOrEqual(1);
    }
  });
});

describe('graduations under a tag', () => {
  const tick = (coord: number) => ({ coord, value: coord, text: String(coord) });
  it('drops a graduation a tag covers, wholly or in part, and keeps the ones clear of every tag', () => {
    // A tag 8 px each side of 100, a text 6 px each side of its graduation.
    const covered = coveredTicks([tick(60), tick(86), tick(100), tick(114), tick(140)], [100], 8, 6);
    expect(covered.map((t) => t.coord)).toEqual([86, 100, 114]);
    expect(coveredTicks([tick(60), tick(140)], [100], 8, 6)).toEqual([]);
  });
});

describe('the axis tags overlay', () => {
  registerAxisTagsOverlay();
  const tokens = new Proxy({ font: 'B612', fontSize: 12 } as Record<string, unknown>, { get: (t, name) => t[name as string] ?? `#${String(name)}` }) as unknown as Tokens;
  const bounding = { width: 70, height: 400, left: 0, top: 0, right: 0, bottom: 0 };
  // Price 200 at the top, 100 at the bottom: 4 px a unit.
  const yAxis = (ticks: number[] = []) => ({
    convertToPixel: (value: number) => (200 - value) * 4,
    getTicks: () => ticks.map((value) => ({ coord: (200 - value) * 4, value, text: value.toFixed(2) })),
    getRange: () => ({}),
    valueToRealValue: (v: number) => v,
    realValueToDisplayValue: (v: number) => v,
    displayValueToText: (v: number, precision: number) => v.toFixed(precision),
  });
  type Line = { color: string };
  const indicator = (patch: Record<string, unknown> = {}) => ({
    visible: true,
    precision: 2,
    shouldFormatBigNumber: false,
    extendData: { collapsed: false },
    figures: [{ key: 'a', type: 'line' }, { key: 'b', type: 'line' }],
    styles: { lines: [{ color: '#c06d33' }, { color: '#24997f' }] as Line[] },
    result: [{ a: 150, b: 150.5 }],
    ...patch,
  });
  const chart = ({ indicators = [indicator()], overlays = [] as unknown[], close = 120 } = {}) => ({
    getDataList: () => [{ close }],
    getStyles: () => ({ indicator: { lines: [{ color: '#line' }], bars: [{ noChangeColor: '#bar' }], circles: [{ noChangeColor: '#dot' }] }, yAxis: { tickText: { size: 12 } } }),
    getIndicators: () => indicators,
    getBarSpace: () => ({}),
    getSymbol: () => ({ pricePrecision: 2 }),
    getOverlays: () => overlays,
    getDecimalFold: () => ({ format: (text: string) => text }),
    getThousandsSeparator: () => ({ format: (text: string) => text.replace(/\B(?=(\d{3})+(?!\d))/g, ',') }),
  });
  type Figure = { type: string; attrs: { x?: number; y?: number; text?: string; coordinates?: { x: number; y: number }[] }; styles: { color?: string; backgroundColor?: string } };
  const figures = (chartArgs: Parameters<typeof chart>[0], ticks: number[] = [], paneId = CANDLE_PANE) =>
    (registered.get(AXIS_TAGS_OVERLAY)!.createYAxisFigures as unknown as (a: unknown) => Figure[])({ chart: chart(chartArgs), yAxis: yAxis(ticks), bounding, overlay: { paneId, extendData: { tokens } } });
  const tags = (list: Figure[]) => list.filter((f) => f.type === 'text');

  it('prints each true value, moves only the tag, and ticks from the axis to its true level', () => {
    const list = figures({});
    // MA 150 and 150,5, 2 px apart, and the last price, 120, far below: drawn from the top down.
    expect(tags(list).map((f) => f.attrs.text)).toEqual(['150.50', '150.00', '120.00']);
    const [higher, lower, last] = tags(list).map((f) => f.attrs.y!);
    expect(lower! - higher!).toBeGreaterThanOrEqual(PITCH);
    expect(last).toBe(320);
    const ticks = list.filter((f) => f.type === 'line');
    expect(ticks.map((f) => f.attrs.coordinates![0])).toEqual([{ x: 0, y: 198 }, { x: 0, y: 200 }, { x: 0, y: 320 }]);
    // Every tick ends on its own tag, beside the axis.
    ticks.forEach((tick, i) => {
      const end = tick.attrs.coordinates![1]!;
      expect(end.x).toBe(TAG_TICK);
      expect(Math.abs(end.y - tags(list)[i]!.attrs.y!)).toBeLessThan(8);
    });
    expect(tags(list).every((f) => f.attrs.x === TAG_TICK)).toBe(true);
  });

  it('shortens a big number to one decimal, so it holds in the axis', () => {
    const volume = (value: number) => tags(figures({ indicators: [indicator({ shouldFormatBigNumber: true, precision: 0, figures: [{ key: 'a', type: 'line' }], result: [{ a: value }] })] }, [], 'volume')).map((f) => f.attrs.text);
    expect(volume(145_441_000)).toEqual(['145.4M']);
    expect(volume(35_082_000_000)).toEqual(['35.1B']);
    expect(volume(560_000_000)).toEqual(['560M']);
  });

  it('keeps two values on one pixel in their order, the higher above', () => {
    // klinecharts rounds each height to the pixel: 149,90 and 150,00 both on 200, the lower one listed first.
    const rounding = { ...yAxis(), convertToPixel: (value: number) => Math.round((200 - value) * 4) };
    const list = (registered.get(AXIS_TAGS_OVERLAY)!.createYAxisFigures as unknown as (a: unknown) => Figure[])({
      chart: chart({ indicators: [indicator({ result: [{ a: 149.9 }] })], close: 150 }),
      yAxis: rounding,
      bounding,
      overlay: { paneId: CANDLE_PANE, extendData: { tokens } },
    });
    expect(tags(list).sort((x, y) => x.attrs.y! - y.attrs.y!).map((f) => f.attrs.text)).toEqual(['150.00', '149.90']);
  });

  it('hides the graduations under a tag, and only those', () => {
    // Graduations at 150 (under the MA's tags), 130 and 110.
    const masks = figures({}, [150, 130, 110]).filter((f) => f.type === 'rect');
    expect(masks).toHaveLength(1);
    expect(masks[0]!.attrs.y! + 7).toBe(200);
    expect(masks[0]!.styles.color).toBe(tokens.night);
  });

  it('tags no line unticked, nor any line of a hidden indicator or of a folded pane', () => {
    const unticked = indicator({ styles: { lines: [{ color: 'transparent' }, { color: '#24997f' }] } });
    expect(tags(figures({ indicators: [unticked] }, [], 'pane_rsi')).map((f) => f.attrs.text)).toEqual(['150.50']);
    expect(tags(figures({ indicators: [indicator({ visible: false })] }, [], 'pane_rsi'))).toEqual([]);
    expect(tags(figures({ indicators: [indicator({ extendData: { collapsed: true } })] }, [], 'pane_rsi'))).toEqual([]);
  });

  it('keeps a value beyond the pane at the edge it went past, a triangle pointing there; an account line not', () => {
    const above = figures({ indicators: [indicator({ result: [{ a: 250 }] })], close: 99 });
    expect(tags(above).map((f) => [f.attrs.text, f.attrs.y])).toEqual([['250.00', 8], ['99.00', 392]]);
    const [up, down] = above.filter((f) => f.type === 'polygon').map((f) => f.attrs.coordinates!.map((c) => c.y));
    // The tip above the base for the value over the pane, under it for the one below.
    expect(up![2]).toBeLessThan(up![0]!);
    expect(down![2]).toBeGreaterThan(down![0]!);
    // Several beyond the same edge keep their values' order there, the farthest outermost.
    const two = figures({ indicators: [indicator({ result: [{ a: 230, b: 260 }] })], close: 120 });
    expect(tags(two).map((f) => [f.attrs.text, f.attrs.y])).toEqual([['260.00', 8], ['230.00', 25], ['120.00', 320]]);
    const offScreen = { name: ACCOUNT_LINE_OVERLAY, visible: true, points: [{ value: 260 }], extendData: { kind: 'stop', priceText: '260.00', tokens } };
    expect(tags(figures({ indicators: [], overlays: [offScreen] })).map((f) => f.attrs.text)).toEqual(['120.00']);
  });
});
