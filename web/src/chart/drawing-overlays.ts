import { getOverlayClass, registerOverlay, type Coordinate, type OverlayFigure, type OverlayTemplate } from 'klinecharts';
import { formatCount, formatFixed, formatPct, formatRatio } from '../format.ts';
import { withAlpha, type Tokens } from '../tokens.ts';
import { MINUTE_MS } from '../../../shared/time.ts';
import { anchoredVwap } from '../../../shared/indicator-math.ts';
import { ELLIOTT_WAVES, elliottLabel, elliottLookOf, isElliott, namesBefore, type NamedTurn } from './elliott.ts';
import { lineLookOf, RECT_TOOL, rectLookOf, TEXT_LINE_TOOLS, VWAP_TOOL, vwapLookOf, type LineLook } from './rect.ts';
import { DEFAULT_FIB, extensionPrice, FIB_EXTENSION, FIB_RETRACEMENT, fibSpan, retracementPrice, type FibKind, type FibStyle } from './fib.ts';
import { PITCHFORK_TOOLS, pitchforkLines } from './pitchfork.ts';
import { fitPrice, REGRESSION_DEVIATIONS, REGRESSION_TOOL, regressionFit } from './regression.ts';
import { resolveColor } from './indicator-catalog.ts';
import { LABEL_PADDING, tagFigure } from './theme.ts';
// `t` holds the theme's tokens here: the desk's text function under another name.
import { t as i18n } from '../../../shared/i18n.ts';

const ARROW_TOOL = 'arrow';
// A drawing's text: this far from its line, or inside its box's edges, in pixels.
const TEXT_GAP = 6;
// What a line tool's template is besides its figures: kept as klinecharts (or the desk) made it when the text is added.
const TEMPLATE_KEYS = [
  'totalStep',
  'needDefaultPointFigure',
  'needDefaultXAxisFigure',
  'needDefaultYAxisFigure',
  'styles',
  'createXAxisFigures',
  'createYAxisFigures',
  'performEventPressedMove',
  'performEventMoveForDrawing',
] as const;
// The line tools as they were before their text, taken once: registered again (the theme changed), they would be
// wrapped twice.
const lineBases = new Map<string, OverlayTemplate>();
// The desk's own line tools, kept as registered: klinecharts' registry would give its own tool of the same name back.
const ownTemplates = new Map<string, OverlayTemplate>();
function registerOwn(template: OverlayTemplate): void {
  if (!lineBases.has(template.name)) ownTemplates.set(template.name, template);
  registerOverlay(template);
}
function lineBase(name: string): OverlayTemplate | null {
  const own = ownTemplates.get(name);
  if (own && !lineBases.has(name)) lineBases.set(name, own);
  if (!lineBases.has(name)) {
    const Base = getOverlayClass(name);
    if (!Base) return null;
    const made = new Base() as unknown as Record<string, unknown>;
    lineBases.set(name, { name, ...Object.fromEntries(TEMPLATE_KEYS.map((key) => [key, made[key]])), createPointFigures: made.createPointFigures } as OverlayTemplate);
  }
  return lineBases.get(name)!;
}

// Where a line's text goes: along the stretch drawn (to the pane's edges for a ray or a line), at its start, middle or
// end from left to right, above or below it.
function lineTextAnchor(from: Coordinate, to: Coordinate, { textAlign, textPosition }: Pick<LineLook, 'textAlign' | 'textPosition'>) {
  const [left, right] = from.x <= to.x ? [from, to] : [to, from];
  const at = textAlign === 'left' ? left : textAlign === 'right' ? right : { x: (left.x + right.x) / 2, y: (left.y + right.y) / 2 };
  const x = textAlign === 'left' ? at.x + TEXT_GAP : textAlign === 'right' ? at.x - TEXT_GAP : at.x;
  return { x, y: textPosition === 'above' ? at.y - TEXT_GAP : at.y + TEXT_GAP, align: textAlign, baseline: textPosition === 'above' ? ('bottom' as const) : ('top' as const) };
}
const HORIZONTAL_RAY_TOOL = 'horizontalRayLine';
const ANNOTATION_TOOL = 'simpleAnnotation';
const TAG_TOOL = 'simpleTag';
// The annotation's stem, from just above its point up to the arrow under its text, as klinecharts draws it.
const ANNOTATION = { gap: 6, stem: 50, arrow: 5, arrowHalf: 4 };
const MEASURE_TOOL = 'priceRange';
const VWAP_BAND_ALPHA = 0.6;
// The Fibonacci tools' levels: each in its colour, a faint band of the same colour under it, its ratio and price at its
// left; the settings ride on the drawing (see use-drawings) so a change repaints every one of them.
const FIB_BAND_ALPHA = 0.06;
const FIB_LABEL_GAP = 6;
const FIB_DASH = [4, 4];

const ELLIOTT_LABEL_GAP = 6;
// Circled names (Primary's ①, Ⓐ) come from a fallback font, smaller than the rest at the same size.
const CIRCLED_BOOST = 4;
// A stacked name's line: the label's size and a little air.
const ELLIOTT_LINE_GAP = 3;

const ARROW_HEAD = { length: 10, width: 4 };
// The price axis on a logarithmic scale: the Fibonacci levels follow it.
const isLog = (yAxis: { name?: string }) => yAxis.name === 'logarithm';
const LABEL_GAP = 6;
const LABEL_LINE = 18;
const WASH = 0.1;
const MEASURE_BORDER_ALPHA = 0.6;
// Before klinecharts knows the stock's tick: two decimals.
const FALLBACK_PRECISION = 2;
const precisionOf = (chart: { getSymbol: () => { pricePrecision?: number } | null }) => chart.getSymbol()?.pricePrecision ?? FALLBACK_PRECISION;
const HOUR_MINUTES = 60;
const DAY_MINUTES = 1440;

function head(from: Coordinate, to: Coordinate): OverlayFigure {
  const angle = Math.atan2(to.y - from.y, to.x - from.x);
  const side = (sign: 1 | -1) => ({
    x: to.x - ARROW_HEAD.length * Math.cos(angle) + sign * ARROW_HEAD.width * Math.sin(angle),
    y: to.y - ARROW_HEAD.length * Math.sin(angle) - sign * ARROW_HEAD.width * Math.cos(angle),
  });
  return { type: 'polygon', attrs: { coordinates: [to, side(1), side(-1)] }, styles: { style: 'fill' }, ignoreEvent: true };
}

const box = ([a, b]: Coordinate[]) => [
  { x: a!.x, y: a!.y },
  { x: b!.x, y: a!.y },
  { x: b!.x, y: b!.y },
  { x: a!.x, y: b!.y },
];

function durationText(ms: number): string {
  const minutes = Math.round(Math.abs(ms) / MINUTE_MS);
  if (minutes < HOUR_MINUTES) return i18n('{n} min', { n: minutes });
  if (minutes < DAY_MINUTES) {
    const rest = minutes % HOUR_MINUTES;
    return rest ? i18n('{h} h {m}', { h: Math.floor(minutes / HOUR_MINUTES), m: String(rest).padStart(2, '0') }) : i18n('{h} h', { h: Math.floor(minutes / HOUR_MINUTES) });
  }
  return i18n('{n} j', { n: formatCount(Math.round(minutes / DAY_MINUTES)) });
}

export function registerDrawingOverlays(t: Tokens): void {
  const label = (x: number, y: number, text: string): OverlayFigure =>
    tagFigure(x, y, text, { fill: t.raised, ink: t.ink, border: t.rule }, t, { align: 'center', baseline: 'top', padding: LABEL_PADDING, weight: 400 });


  registerOverlay({
    name: RECT_TOOL,
    totalStep: 3,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: true,
    // Prolonged to an edge of the chart when its look asks (see use-drawings), as TradingView's.
    createPointFigures: ({ overlay, coordinates, bounding }) => {
      const [a, b] = coordinates;
      if (!a || !b) return [];
      const look = rectLookOf(overlay.extendData);
      const { left, right } = fibSpan(a.x, b.x, bounding.width, look.extend);
      const figures: OverlayFigure[] = [{ type: 'polygon', attrs: { coordinates: box([{ x: left, y: a.y }, { x: right, y: b.y }]) }, styles: { style: 'stroke_fill' } }];
      if (!look.text) return figures;
      // The text in the box, at its left, centre or right, top, middle or bottom.
      const top = Math.min(a.y, b.y);
      const bottom = Math.max(a.y, b.y);
      const x = look.textAlign === 'left' ? left + TEXT_GAP : look.textAlign === 'right' ? right - TEXT_GAP : (left + right) / 2;
      const y = look.textBaseline === 'top' ? top + TEXT_GAP : look.textBaseline === 'bottom' ? bottom - TEXT_GAP : (top + bottom) / 2;
      return [
        ...figures,
        {
          type: 'text',
          attrs: { x, y, text: look.text, align: look.textAlign, baseline: look.textBaseline },
          styles: { color: t.ink, size: t.fontSize, family: t.font, backgroundColor: 'transparent' },
        },
      ];
    },
  });

  // A horizontal ray as TradingView draws it: one point, the line from it to the right edge. A ray saved with the two
  // points klinecharts' own asked for keeps its first.
  registerOwn({
    name: HORIZONTAL_RAY_TOOL,
    totalStep: 2,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: true,
    createPointFigures: ({ coordinates, bounding }) => {
      const [at] = coordinates;
      return at ? [{ type: 'line', attrs: { coordinates: [at, { x: bounding.width, y: at.y }] } }] : [];
    },
  });

  // klinecharts' annotation and tag catch no click (each of their figures ignores events, and they have no handle): one
  // drawn could be neither selected, moved, retyped nor deleted. The same drawings, caught by their point, line and text.
  const noteOf = (extendData: unknown) => (typeof extendData === 'string' ? extendData : '');
  registerOverlay({
    name: ANNOTATION_TOOL,
    totalStep: 2,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: true,
    styles: { line: { style: 'dashed' } },
    createPointFigures: ({ overlay, coordinates }) => {
      const [at] = coordinates;
      if (!at) return [];
      const stemTop = at.y - ANNOTATION.gap - ANNOTATION.stem;
      const tip = stemTop - ANNOTATION.arrow;
      return [
        { type: 'line', attrs: { coordinates: [{ x: at.x, y: at.y - ANNOTATION.gap }, { x: at.x, y: stemTop }] } },
        { type: 'polygon', attrs: { coordinates: [{ x: at.x, y: stemTop }, { x: at.x - ANNOTATION.arrowHalf, y: tip }, { x: at.x + ANNOTATION.arrowHalf, y: tip }] } },
        { type: 'text', attrs: { x: at.x, y: tip, text: noteOf(overlay.extendData), align: 'center', baseline: 'bottom' } },
      ];
    },
  });
  // The tag: a line across the pane at its price, its text (or its price) on the price axis.
  registerOverlay({
    name: TAG_TOOL,
    totalStep: 2,
    needDefaultPointFigure: true,
    styles: { line: { style: 'dashed' } },
    createPointFigures: ({ coordinates, bounding }) => {
      const [at] = coordinates;
      return at ? [{ type: 'line', attrs: { coordinates: [{ x: 0, y: at.y }, { x: bounding.width, y: at.y }] } }] : [];
    },
    createYAxisFigures: ({ chart, overlay, coordinates, bounding, yAxis }) => {
      const [at] = coordinates;
      const price = overlay.points[0]?.value;
      if (!at) return [];
      const fromZero = yAxis?.isFromZero() ?? false;
      const text = noteOf(overlay.extendData) || (price === undefined ? '' : formatFixed(price, precisionOf(chart)));
      return [{ type: 'text', attrs: { x: fromZero ? 0 : bounding.width, y: at.y, text, align: fromZero ? 'left' : 'right', baseline: 'middle' } }];
    },
  });

  registerOwn({
    name: ARROW_TOOL,
    totalStep: 3,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: true,
    createPointFigures: ({ coordinates }) => {
      const [from, to] = coordinates;
      if (!from || !to) return [];
      return [{ type: 'line', attrs: { coordinates: [from, to] } }, head(from, to)];
    },
  });

  const ratioText = formatRatio;
  // The levels of a Fibonacci drawing between `from` and `to` (prolonged when asked), from a price per ratio.
  const fibFigures = (fib: FibStyle, from: number, to: number, width: number, precision: number, priceAt: (ratio: number) => number, yAt: (price: number) => number) => {
    const { left, right } = fibSpan(from, to, width, fib.extend);
    const shown = fib.levels.filter((l) => l.visible).toSorted((x, y) => x.value - y.value);
    const crisp = (y: number) => (fib.width % 2 === 1 ? Math.round(y) + 0.5 : Math.round(y));
    const bands: OverlayFigure[] = fib.fill
      ? shown.slice(1).map((level, i) => {
          const top = yAt(priceAt(shown[i]!.value));
          const bottom = yAt(priceAt(level.value));
          return {
            type: 'rect',
            ignoreEvent: true,
            attrs: { x: left, y: Math.min(top, bottom), width: right - left, height: Math.abs(bottom - top) },
            styles: { style: 'fill', color: withAlpha(resolveColor(t, level.color), FIB_BAND_ALPHA) },
          };
        })
      : [];
    const lines: OverlayFigure[] = shown.flatMap((level) => {
      const price = priceAt(level.value);
      const y = crisp(yAt(price));
      const color = resolveColor(t, level.color);
      const text = [fib.ratios ? ratioText(level.value) : null, fib.prices ? `(${formatFixed(price, precision)})` : null].filter(Boolean).join(' ');
      return [
        { type: 'line', attrs: { coordinates: [{ x: left, y }, { x: right, y }] }, styles: { color, size: fib.width } },
        ...(text
          ? [
              {
                type: 'text',
                ignoreEvent: true,
                attrs: { x: Math.min(from, to) - FIB_LABEL_GAP, y, text, align: 'right', baseline: 'middle' },
                styles: { color, size: t.fontSize, family: t.font, backgroundColor: 'transparent' },
              } satisfies OverlayFigure,
            ]
          : []),
      ];
    });
    return [...bands, ...lines];
  };
  const fibOf = (extendData: unknown, kind: FibKind): FibStyle => (extendData && typeof extendData === 'object' ? (extendData as FibStyle) : DEFAULT_FIB[kind]);
  // The dashed path through the drawing's points catches the pointer: hovering it shows every point's handle. An
  // extension's A and B lie left of its levels, out of reach otherwise: only C could be grabbed again.
  const path = (points: Coordinate[]): OverlayFigure => ({
    type: 'line',
    attrs: { coordinates: points },
    styles: { style: 'dashed', dashedValue: FIB_DASH, color: t['ink-2'], size: 1 },
  });

  // Andrews' pitchfork and its Schiff variants (pitchfork.ts): the pivot, then the two swings; the dashed path between
  // the swings catches the pointer, the median and the tines run to the pane's edge.
  for (const tool of PITCHFORK_TOOLS) {
    registerOverlay({
      name: tool,
      totalStep: 4,
      needDefaultPointFigure: true,
      needDefaultXAxisFigure: true,
      needDefaultYAxisFigure: true,
      createPointFigures: ({ coordinates, bounding }) => {
        const [pivot, second, third] = coordinates;
        if (!pivot || !second) return [];
        const lines = third ? pitchforkLines(tool, [pivot, second, third], bounding.width) : null;
        if (!lines) return [path(third ? [pivot, second, third] : [pivot, second])];
        return [path([second, third!]), { type: 'line', attrs: { coordinates: lines.median } }, ...lines.tines.map((tine): OverlayFigure => ({ type: 'line', attrs: { coordinates: tine } }))];
      },
    });
  }

  // The regression channel (regression.ts): the closes between its two points fitted by least squares, the fit line,
  // its parallels two standard deviations away with a wash between them, and the fit's R² at its end.
  registerOverlay({
    name: REGRESSION_TOOL,
    totalStep: 3,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: true,
    createPointFigures: ({ chart, overlay, coordinates, xAxis, yAxis }) => {
      const [a, b] = coordinates;
      const [pa, pb] = overlay.points;
      if (!a || !b) return [];
      const data = chart.getDataList();
      if (!xAxis || !yAxis || pa?.dataIndex === undefined || pb?.dataIndex === undefined || data.length === 0) return [path([a, b])];
      const from = Math.max(0, Math.min(pa.dataIndex, pb.dataIndex));
      const to = Math.min(data.length - 1, Math.max(pa.dataIndex, pb.dataIndex));
      const closes = data.slice(from, to + 1).map((bar) => bar.close);
      const fit = regressionFit(closes);
      if (!fit) return [path([a, b])];
      const last = closes.length - 1;
      const x0 = xAxis.convertToPixel(from);
      const x1 = xAxis.convertToPixel(to);
      const line = (deviations: number): [Coordinate, Coordinate] => [
        { x: x0, y: yAxis.convertToPixel(fitPrice(fit, 0, deviations)) },
        { x: x1, y: yAxis.convertToPixel(fitPrice(fit, last, deviations)) },
      ];
      const centre = line(0);
      const upper = line(REGRESSION_DEVIATIONS);
      const lower = line(-REGRESSION_DEVIATIONS);
      return [
        { type: 'polygon', ignoreEvent: true, attrs: { coordinates: [upper[0], upper[1], lower[1], lower[0]] }, styles: { style: 'fill', color: withAlpha(t['ink-2'], WASH) } },
        { type: 'line', attrs: { coordinates: centre } },
        { type: 'line', attrs: { coordinates: upper }, styles: { style: 'dashed' } },
        { type: 'line', attrs: { coordinates: lower }, styles: { style: 'dashed' } },
        {
          type: 'text',
          ignoreEvent: true,
          attrs: { x: x1 + LABEL_GAP, y: centre[1].y, text: `R² ${formatFixed(fit.r2, 2)}`, align: 'left', baseline: 'middle' },
          styles: { color: t['ink-2'], size: t.fontSize, family: t.font, backgroundColor: 'transparent' },
        },
      ];
    },
  });

  // TradingView's Fibonacci retracement: drawn from A, the start of the move, to B, its end; the levels run between them.
  registerOverlay({
    name: FIB_RETRACEMENT,
    totalStep: 3,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: true,
    createPointFigures: ({ chart, overlay, coordinates, bounding, yAxis }) => {
      const [a, b] = coordinates;
      const [start, end] = overlay.points;
      if (!a || !b || !yAxis || start?.value === undefined || end?.value === undefined) return [];
      const fib = fibOf(overlay.extendData, 'retracement');
      const precision = precisionOf(chart);
      return [
        path([a, b]),
        ...fibFigures(fib, a.x, b.x, bounding.width, precision, (r) => retracementPrice(start.value!, end.value!, r, isLog(yAxis)), (p) => yAxis.convertToPixel(p)),
      ];
    },
  });

  // TradingView's trend-based Fibonacci extension: A to B is the move, C the end of its pullback; the levels project the
  // move from C, over the span of the move's own length in time.
  registerOverlay({
    name: FIB_EXTENSION,
    totalStep: 4,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: true,
    createPointFigures: ({ chart, overlay, coordinates, bounding, yAxis }) => {
      const [a, b, c] = coordinates;
      const [pa, pb, pc] = overlay.points;
      if (!a || !b) return [];
      if (!c || !yAxis || pa?.value === undefined || pb?.value === undefined || pc?.value === undefined) return [path([a, b])];
      const fib = fibOf(overlay.extendData, 'extension');
      const precision = precisionOf(chart);
      const reach = Math.max(Math.abs(b.x - a.x), Math.abs(c.x - b.x));
      return [
        path([a, b, c]),
        ...fibFigures(fib, c.x, c.x + reach, bounding.width, precision, (r) => extensionPrice(pa.value!, pb.value!, pc.value!, r, isLog(yAxis)), (p) => yAxis.convertToPixel(p)),
      ];
    },
  });

  // Each wave's path and the names of its turns, in its own look (see use-drawings). Without its path, a wave is caught
  // by its names.
  for (const [name, labels] of Object.entries(ELLIOTT_WAVES)) {
    registerOverlay({
      name,
      totalStep: labels.length + 2,
      needDefaultPointFigure: true,
      needDefaultXAxisFigure: true,
      needDefaultYAxisFigure: true,
      createPointFigures: ({ chart, overlay, coordinates, yAxis }) => {
        if (coordinates.length < 2) return [];
        const look = elliottLookOf(overlay.extendData);
        const color = resolveColor(t, look.color);
        const line = t.fontSize + 1 + CIRCLED_BOOST + ELLIOTT_LINE_GAP;
        // The names the stock's other waves give their turns, to stack ours with theirs where they meet.
        const named: NamedTurn[] = yAxis
          ? chart
              .getOverlays({ groupId: overlay.groupId })
              .filter((other) => other.id !== overlay.id && other.visible && other.paneId === overlay.paneId && isElliott(other.name))
              .flatMap((other) => {
                const degree = elliottLookOf(other.extendData).degree;
                const names = ELLIOTT_WAVES[other.name as keyof typeof ELLIOTT_WAVES];
                return other.points.slice(1).flatMap((point, i) => {
                  const before = other.points[i]?.value;
                  if (!names[i] || point.timestamp === undefined || point.value === undefined || before === undefined) return [];
                  return [{ id: other.id, degree, timestamp: point.timestamp, y: yAxis.convertToPixel(point.value), top: point.value > before }];
                });
              })
          : [];
        const turns: OverlayFigure[] = coordinates.slice(1).flatMap((at, i) => {
          const text = labels[i];
          if (!text) return [];
          const top = at.y < coordinates[i]!.y;
          const timestamp = overlay.points[i + 1]?.timestamp;
          const out = ELLIOTT_LABEL_GAP + (timestamp === undefined ? 0 : namesBefore({ id: overlay.id, degree: look.degree, timestamp, y: at.y, top }, named, line) * line);
          return [
            {
              type: 'text',
              ignoreEvent: look.line,
              attrs: { x: at.x, y: top ? at.y - out : at.y + out, text: elliottLabel(look.degree, text), align: 'center', baseline: top ? 'bottom' : 'top' },
              styles: { color, size: t.fontSize + 1 + (look.degree === 'primary' ? CIRCLED_BOOST : 0), family: t.font, weight: 700, backgroundColor: 'transparent' },
            } satisfies OverlayFigure,
          ];
        });
        return [...(look.line ? [{ type: 'line', attrs: { coordinates }, styles: { color, size: look.width } } satisfies OverlayFigure] : []), ...turns];
      },
    });
  }

  // TradingView's price range: the move between two points, in price, percent, bars and time.
  registerOverlay({
    name: MEASURE_TOOL,
    totalStep: 3,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: true,
    createPointFigures: ({ chart, overlay, coordinates }) => {
      const [from, to] = coordinates;
      const [start, end] = overlay.points;
      if (!from || !to || start?.value === undefined || end?.value === undefined) return [];
      const move = end.value - start.value;
      const precision = precisionOf(chart);
      // A drawing read back from the engine has timestamps only: count the bars between them in the data.
      const data = chart.getDataList();
      const indexOf = (point: typeof start) =>
        point.dataIndex ?? data.findIndex((bar) => bar.timestamp >= (point.timestamp ?? Number.POSITIVE_INFINITY));
      const bars = Math.abs(indexOf(end) - indexOf(start));
      const x = (from.x + to.x) / 2;
      const below = Math.max(from.y, to.y) + LABEL_GAP;
      const sign = move > 0 ? '+' : '';
      return [
        {
          type: 'polygon',
          attrs: { coordinates: box(coordinates) },
          styles: { style: 'stroke_fill', color: withAlpha(t['series-4'], WASH), borderColor: withAlpha(t['series-4'], MEASURE_BORDER_ALPHA) },
        },
        { type: 'line', attrs: { coordinates: [{ x, y: from.y }, { x, y: to.y }] }, ignoreEvent: true },
        head({ x, y: from.y }, { x, y: to.y }),
        label(x, below, `${sign}${formatFixed(move, precision)} (${formatPct((move / start.value) * 100, 2, true)})`),
        label(x, below + LABEL_LINE, `${i18n('{count} bougie', { count: bars })}, ${durationText((end.timestamp ?? 0) - (start.timestamp ?? 0))}`),
      ];
    },
  });

  // The VWAP from the bar clicked on: what those who bought since then paid on average, in the session VWAP's sky blue,
  // named at its end, with its bands at one and two deviations when its look asks for them. Its point keeps only its
  // time; its lines run through the bars on screen.
  registerOverlay({
    name: VWAP_TOOL,
    totalStep: 2,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    createPointFigures: ({ chart, overlay, xAxis, yAxis }) => {
      const at = overlay.points[0]?.timestamp;
      if (at === undefined || !xAxis || !yAxis) return [];
      const data = chart.getDataList();
      const anchor = data.findIndex((bar) => bar.timestamp >= at);
      if (anchor < 0) return [];
      const { from, to } = chart.getVisibleRange();
      const last = Math.min(to, data.length) - 1;
      if (last < anchor) return [];
      const vwap = anchoredVwap(data.slice(anchor, last + 1), 0);
      const path = (at: (row: { vwap: number; sigma: number }) => number): Coordinate[] => {
        const line: Coordinate[] = [];
        for (let i = Math.max(anchor, from - 1); i <= last; i++) {
          const row = vwap[i - anchor];
          if (row) line.push({ x: xAxis.convertToPixel(i), y: yAxis.convertToPixel(at(row)) });
        }
        return line;
      };
      const label = (end: Coordinate, text: string, color: string): OverlayFigure => ({
        type: 'text',
        attrs: { x: end.x + TEXT_GAP, y: end.y, text, align: 'left', baseline: 'middle' },
        styles: { color, size: t.fontSize, family: t.font, backgroundColor: 'transparent' },
        ignoreEvent: true,
      });
      const average = path((row) => row.vwap);
      const end = average.at(-1);
      if (!end) return [];
      const faint = withAlpha(t['series-3'], VWAP_BAND_ALPHA);
      const bands = vwapLookOf(overlay.extendData).bands.flatMap((k) =>
        [1, -1].flatMap((sign) => {
          const band = path((row) => row.vwap + sign * k * row.sigma);
          return [
            { type: 'line', attrs: { coordinates: band }, styles: { color: faint, size: 1, style: 'dashed', dashedValue: FIB_DASH }, ignoreEvent: true } satisfies OverlayFigure,
            label(band.at(-1)!, `${sign > 0 ? '+' : '−'}${k}σ`, faint),
          ];
        }),
      );
      return [{ type: 'line', attrs: { coordinates: average }, styles: { color: t['series-3'], size: 1.5 } }, label(end, i18n('VWAP ancré'), t['series-3']), ...bands];
    },
  });

  // The line tools with their text, written along the line as TradingView does: each drawn as before, the text added.
  for (const name of TEXT_LINE_TOOLS) {
    const base = lineBase(name);
    if (!base?.createPointFigures) continue;
    const drawLine = base.createPointFigures;
    registerOverlay({
      ...base,
      createPointFigures: (params) => {
        const drawn = drawLine(params);
        const figures = Array.isArray(drawn) ? drawn : [drawn];
        const look = lineLookOf(params.overlay.extendData);
        const line = figures.find((f) => f.type === 'line')?.attrs as { coordinates?: Coordinate[] } | undefined;
        const [from, to] = [line?.coordinates?.[0], line?.coordinates?.at(-1)];
        if (!look.text || !from || !to) return figures;
        const anchor = lineTextAnchor(from, to, look);
        return [
          ...figures,
          {
            type: 'text',
            attrs: { x: anchor.x, y: anchor.y, text: look.text, align: anchor.align, baseline: anchor.baseline },
            styles: { color: t['series-4'], size: t.fontSize, family: t.font, backgroundColor: 'transparent' },
          },
        ];
      },
    });
  }
}
