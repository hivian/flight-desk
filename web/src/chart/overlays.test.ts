import type * as KLineCharts from 'klinecharts';
import type { OverlayTemplate } from 'klinecharts';
import { describe, expect, it, vi } from 'vitest';
import type { Tokens } from '../tokens.ts';

// The overlays as KLineChart holds them: each template captured as it registers, its figures asked with coordinates
// the test picks. KLineChart reads the browser's user agent as it loads, and measures texts on a canvas: a window
// enough for the first, a width by the letter for the second.
const registered = vi.hoisted(() => {
  (globalThis as { window?: unknown }).window ??= { navigator: { userAgent: 'node' } };
  return new Map<string, OverlayTemplate>();
});
vi.mock('klinecharts', async (importOriginal) => {
  const real = await importOriginal<typeof KLineCharts>();
  return {
    ...real,
    registerOverlay: (template: OverlayTemplate) => registered.set(template.name, template),
    utils: { ...real.utils, calcTextWidth: (text: string) => text.length * 6 },
  };
});

const { registerEventMarkOverlay, EVENT_MARK_OVERLAY } = await import('./event-mark-overlay.ts');
const { registerSessionLineOverlay, sessionLineAxisTags } = await import('./session-line-overlay.ts');
const { SESSION_LINE_OVERLAY } = await import('./session-line.ts');
const { registerAccountLineOverlay, accountLineAxisTags, LINE_BUTTON } = await import('./account-line-overlay.ts');
const { registerPositionOverlay, POSITION_OVERLAY, grabbedLevel, planAxisTags, planFromPoints, pointsFromPlan } = await import('./position-overlay.ts');
const { ACCOUNT_LINE_OVERLAY } = await import('./account-lines.ts');
const { tickRule } = await import('../../../shared/risk.ts');
const { registerDrawingOverlays } = await import('./drawing-overlays.ts');
const { elliottLabel, DEFAULT_ELLIOTT } = await import('./elliott.ts');
const { FIB_RETRACEMENT, FIB_EXTENSION, DEFAULT_FIB } = await import('./fib.ts');

const tokens = new Proxy({ font: 'B612', fontSize: 11 } as Record<string, unknown>, { get: (t, name) => t[name as string] ?? `#${String(name)}` }) as unknown as Tokens;
const bounding = { width: 800, height: 400, left: 0, top: 0, right: 0, bottom: 0 };
type Figure = { type?: string; key?: string; ignoreEvent?: boolean; attrs: { text?: string; x?: number; y?: number; coordinates?: { y: number }[] } };
const figuresOf = (name: string, args: Record<string, unknown>, which: 'createPointFigures' | 'createYAxisFigures' = 'createPointFigures') =>
  (registered.get(name)![which] as unknown as (a: unknown) => Figure[])({ bounding, ...args });
const texts = (figures: Figure[]) => figures.flatMap((f) => (f.type === 'text' ? [f.attrs.text] : []));

registerEventMarkOverlay();
registerSessionLineOverlay();
registerAccountLineOverlay();
registerPositionOverlay();

describe('event marks', () => {
  it('writes a dividend or a split at the foot of its candle, nothing off screen', () => {
    const overlay = { extendData: { text: 'D 3,20', tone: 'muted', tokens } };
    const [mark] = figuresOf(EVENT_MARK_OVERLAY, { coordinates: [{ x: 100, y: 0 }], overlay });
    expect(mark).toMatchObject({ ignoreEvent: true, attrs: { text: 'D 3,20', x: 100, y: 396 } });
    expect(figuresOf(EVENT_MARK_OVERLAY, { coordinates: [{ x: 900, y: 0 }], overlay })).toEqual([]);
    expect(figuresOf(EVENT_MARK_OVERLAY, { coordinates: [{ x: 10, y: 0 }], overlay: { extendData: { text: 'R', tone: 'good', tokens } } })).toHaveLength(1);
  });
});

describe('session line', () => {
  const overlay = { extendData: { tag: 'PRÉ', priceText: '153,20', tokens } };
  it('draws a dashed line with its tag at the right edge, nothing out of the prices shown', () => {
    const figures = figuresOf(SESSION_LINE_OVERLAY, { coordinates: [{ x: 0, y: 120 }], overlay });
    expect(figures[0]).toMatchObject({ type: 'line', attrs: { coordinates: [{ y: 120 }, { y: 120 }] } });
    expect(texts(figures)).toEqual(['PRÉ']);
    expect(figuresOf(SESSION_LINE_OVERLAY, { coordinates: [{ x: 0, y: -5 }], overlay })).toEqual([]);
  });

  it('tags the axis with its price in the grey of its line, stacked with the others (axis-tags.ts)', () => {
    expect(sessionLineAxisTags({ ...overlay, points: [{ value: 153.2 }] } as never)).toEqual([{ value: 153.2, text: '153,20', colors: { fill: tokens.muted, ink: tokens.night } }]);
  });
});

describe('account lines', () => {
  const line = (patch: Record<string, unknown>) => ({
    extendData: { id: 'o1', kind: 'stop', price: 149, priceText: '149,00', label: 'Stop', pnl: null, orderId: 'o1', editable: true, drafted: false, closable: false, tokens, ...patch },
  });

  it("draws a desk order's line grabbable, with its cancel button, and a drafted one with confirm and discard", () => {
    const order = figuresOf(ACCOUNT_LINE_OVERLAY, { coordinates: [{ x: 0, y: 200 }], overlay: line({}) });
    expect(order[0]).toMatchObject({ type: 'rect' });
    expect(order.find((f) => f.key === LINE_BUTTON.cancel)).toBeDefined();
    const drafted = figuresOf(ACCOUNT_LINE_OVERLAY, { coordinates: [{ x: 0, y: 200 }], overlay: line({ drafted: true }) });
    expect(drafted.filter((f) => f.key).map((f) => f.key)).toEqual([LINE_BUTTON.confirm, LINE_BUTTON.discard]);
  });

  it('draws the position with its P&L and its close button, an order placed elsewhere without handle', () => {
    const position = figuresOf(ACCOUNT_LINE_OVERLAY, {
      coordinates: [{ x: 0, y: 200 }],
      overlay: line({ kind: 'position', label: '▲ Long 40', pnl: { text: '+120 €', gain: true }, orderId: null, editable: false, closable: true }),
    });
    expect(texts(position)).toEqual(['▲ Long 40', '+120 €', 'Solder']);
    const elsewhere = figuresOf(ACCOUNT_LINE_OVERLAY, { coordinates: [{ x: 0, y: 200 }], overlay: line({ editable: false }) });
    expect(elsewhere.some((f) => f.type === 'rect')).toBe(false);
  });

  it('keeps an off-screen line at the edge it went past, pointing there, and tags the axis with its price', () => {
    const above = figuresOf(ACCOUNT_LINE_OVERLAY, { coordinates: [{ x: 0, y: -50 }], overlay: line({}) });
    expect(texts(above)).toEqual(['▲ Stop 149,00']);
    const below = figuresOf(ACCOUNT_LINE_OVERLAY, { coordinates: [{ x: 0, y: 500 }], overlay: line({}) });
    expect(texts(below)).toEqual(['▼ Stop 149,00']);
    // On the axis its price, at its line's level; none at the axis' edge, where the pane's tag already waits.
    expect(accountLineAxisTags({ ...line({}), points: [{ value: 149 }] } as never)).toMatchObject([{ value: 149, text: '149,00', edge: false }]);
  });
});

describe('position box', () => {
  const tickOf = tickRule({ minTick: 0.02, tickBands: [] } as never);
  const plan = { side: 'LONG' as const, entry: 152, stop: 149, target: 160 };
  const data = (patch: Record<string, unknown> = {}) => ({
    side: 'LONG',
    sizing: { riskPct: 0.5, nav: 100_000, fxToBase: 1 },
    tickOf,
    tokens,
    info: { prices: true, amounts: true, r: true, percent: true, atr: true, adr: true, shares: true },
    currency: 'EUR',
    orderType: 'LMT',
    lastPrice: null,
    figures: true,
    volatility: { atr: null, adr: null },
    ...patch,
  });
  const coordinates = [{ x: 400, y: 200 }, { x: 400, y: 260 }, { x: 400, y: 40 }];
  const overlay = (patch: Record<string, unknown> = {}) => ({ points: pointsFromPlan(plan, 1), extendData: data(patch) });

  it('reads a plan from its points on the tick and back, and tells a level grabbed by its band', () => {
    expect(planFromPoints('LONG', [{ value: 152.01 }, { value: 149.03 }, { value: 159.99 }], tickOf)).toEqual({ side: 'LONG', entry: 152, stop: 149.04, target: 160 });
    expect(pointsFromPlan(plan, 7)).toEqual([{ timestamp: 7, value: 152 }, { timestamp: 7, value: 149 }, { timestamp: 7, value: 160 }]);
    expect(grabbedLevel('grab:stop')).toBe('stop');
    expect(grabbedLevel(undefined)).toBeNull();
  });

  it('draws the zones, the lines, a chip per level with every figure asked, and a band per level last', () => {
    const figures = figuresOf(POSITION_OVERLAY, { coordinates, overlay: overlay() });
    const written = texts(figures);
    expect(written).toHaveLength(3);
    expect(written.some((t) => t!.startsWith('▲ Achat 152,00'))).toBe(true);
    expect(written.some((t) => t!.includes('actions'))).toBe(true);
    expect(figures.slice(-3).map((f) => f.key)).toEqual(['grab:target', 'grab:stop', 'grab:entry']);
  });

  it('draws no chip while the box is neither hovered nor held, and says what is wrong with an incoherent plan whatever is shown', () => {
    expect(texts(figuresOf(POSITION_OVERLAY, { coordinates, overlay: overlay({ figures: false }) }))).toEqual([]);
    const incoherent = { points: pointsFromPlan({ ...plan, stop: 155 }, 1), extendData: data({ info: { prices: false, amounts: false, r: false, percent: false, shares: false } }) };
    // What is wrong with it, in the ticket's words: here a stop over the entry of a purchase.
    expect(texts(figuresOf(POSITION_OVERLAY, { coordinates, overlay: incoherent })).join(' ')).toMatch(/stop doit être sous/i);
    expect(figuresOf(POSITION_OVERLAY, { coordinates: coordinates.slice(0, 2), overlay: overlay() })).toEqual([]);
  });

  it('measures an order at the market from the last price, the entry line left where it was drawn', () => {
    const atMarket = { points: pointsFromPlan(plan, 1), extendData: data({ orderType: 'MKT', lastPrice: 153, sizing: { riskPct: 0.5, nav: 100_000, fxToBase: 1, shares: 30 } }) };
    const written = texts(figuresOf(POSITION_OVERLAY, { coordinates, overlay: atMarket })).join(' ').replace(/\s/g, ' ');
    // 30 shares at 153 with the stop at 149: 120 € at risk, said at the market.
    expect(written).toMatch(/au marché ≈ 153,00/);
    expect(written).toMatch(/120 €/);
  });

  it('tells the stop and the target distances in ATR and ADR, none while the volatility is unknown', () => {
    // Entry 152, stop 149 (3 away), target 160 (8 away); ATR 2, ADR 4.
    const written = texts(figuresOf(POSITION_OVERLAY, { coordinates, overlay: overlay({ volatility: { atr: 2, adr: 4 } }) })).join(' ');
    expect(written).toContain('1,5 ATR · 0,75 ADR');
    expect(written).toContain('4,0 ATR · 2,0 ADR');
    expect(texts(figuresOf(POSITION_OVERLAY, { coordinates, overlay: overlay({ volatility: { atr: 2, adr: null } }) })).join(' ')).not.toContain('ADR');
    expect(texts(figuresOf(POSITION_OVERLAY, { coordinates, overlay: overlay() })).join(' ')).not.toContain('ATR');
    // Each shown or not on its own.
    const adrOnly = texts(figuresOf(POSITION_OVERLAY, { coordinates, overlay: overlay({ volatility: { atr: 2, adr: 4 }, info: { ...overlay().extendData.info, atr: false } }) })).join(' ');
    expect(adrOnly).toContain('0,75 ADR');
    expect(adrOnly).not.toContain('ATR');
  });

  it('tags each level on the axis with its price', () => {
    const points = [{ value: 152.004 }, { value: 149 }, { value: 160 }];
    // At its line's level, its price to the tick as the ticket writes it.
    expect(planAxisTags({ ...overlay(), points } as never).map(({ value, text }) => [value, text])).toEqual([[152.004, '152,00'], [149, '149,00'], [160, '160,00']]);
  });
});

describe('drawing tools', () => {
  registerDrawingOverlays(tokens);
  const chart = (data: { timestamp: number }[] = []) => ({ getSymbol: () => ({ pricePrecision: 2 }), getDataList: () => data });
  const yAxis = { convertToPixel: (price: number) => 400 - price };

  it('draws a rectangle on two points, an arrow with its head, nothing before the second point', () => {
    expect(figuresOf('rect', { overlay: {}, coordinates: [{ x: 10, y: 10 }] })).toEqual([]);
    expect(figuresOf('rect', { overlay: {}, coordinates: [{ x: 10, y: 10 }, { x: 50, y: 80 }] })[0]).toMatchObject({ type: 'polygon' });
    expect(figuresOf('arrow', { overlay: {}, coordinates: [{ x: 10, y: 10 }, { x: 50, y: 80 }] }).map((f) => f.type)).toEqual(['line', 'polygon']);
    expect(figuresOf('arrow', { overlay: {}, coordinates: [{ x: 10, y: 10 }] })).toEqual([]);
  });

  it('measures a move: its change and percent, its bars and its duration, under the box', () => {
    const data = Array.from({ length: 10 }, (_, i) => ({ timestamp: i * 3_600_000 }));
    const overlay = { points: [{ value: 100, timestamp: 0, dataIndex: 0 }, { value: 110, timestamp: 5 * 3_600_000 + 30 * 60_000, dataIndex: 5 }] };
    const written = texts(figuresOf('priceRange', { chart: chart(data), overlay, coordinates: [{ x: 10, y: 300 }, { x: 60, y: 290 }] }));
    expect(written.map((t) => t!.replace(/\s/g, ' '))).toEqual(['+10,00 (+10 %)', '5 bougies, 5 h 30']);
    const days = { points: [{ value: 100, timestamp: 0 }, { value: 90, timestamp: 3 * 86_400_000 }] };
    expect(texts(figuresOf('priceRange', { chart: chart(data), overlay: days, coordinates: [{ x: 10, y: 300 }, { x: 60, y: 310 }] }))[1]).toMatch(/3 j$/);
    const minutes = { points: [{ value: 100, timestamp: 0 }, { value: 100, timestamp: 20 * 60_000 }] };
    expect(texts(figuresOf('priceRange', { chart: chart(data), overlay: minutes, coordinates: [{ x: 10, y: 300 }, { x: 60, y: 300 }] }))[1]).toMatch(/20 min$/);
  });

  it('draws the anchored VWAP from the bar its point names, through the bars on screen', () => {
    const bars = [
      { timestamp: 1, high: 9, low: 6, close: 6, volume: 100 },
      { timestamp: 2, high: 12, low: 9, close: 9, volume: 100 },
      { timestamp: 3, high: 15, low: 12, close: 12, volume: 300 },
    ];
    const anchored = { getDataList: () => bars, getVisibleRange: () => ({ from: 0, to: 3 }) };
    const axis = { convertToPixel: (v: number) => v };
    const figures = figuresOf('anchoredVwap', { chart: anchored, xAxis: axis, yAxis: axis, overlay: { points: [{ timestamp: 2, value: 50 }] } });
    const line = figures[0] as unknown as { attrs: { coordinates: { x: number; y: number }[] } };
    // From the second bar: its typical price, then weighted with the third's.
    expect(line.attrs.coordinates).toEqual([{ x: 1, y: 10 }, { x: 2, y: (10 * 100 + 13 * 300) / 400 }]);
    expect(texts(figures)).toEqual(['VWAP ancré']);
    // The bands asked for: one deviation each side of the average, named at their end.
    const banded = figuresOf('anchoredVwap', { chart: anchored, xAxis: axis, yAxis: axis, overlay: { points: [{ timestamp: 2, value: 50 }], extendData: { bands: [1] } } });
    expect(texts(banded)).toEqual(['VWAP ancré', '+1σ', '−1σ']);
    const sigma = Math.sqrt(151.75 - 12.25 * 12.25);
    const ends = banded.filter((f) => f.type === 'line').map((f) => (f as unknown as { attrs: { coordinates: { y: number }[] } }).attrs.coordinates.at(-1)!.y);
    expect(ends.map((y) => Number(y.toFixed(6)))).toEqual([12.25, Number((12.25 + sigma).toFixed(6)), Number((12.25 - sigma).toFixed(6))]);
  });

  it('prolongs a rectangle to the edges its look asks for', () => {
    const corners = (extend: string) =>
      (figuresOf('rect', { overlay: { extendData: { extend } }, coordinates: [{ x: 300, y: 40 }, { x: 100, y: 90 }] })[0] as unknown as { attrs: { coordinates: { x: number }[] } }).attrs.coordinates.map((c) => c.x);
    expect(corners('none')).toEqual([100, 300, 300, 100]);
    expect(corners('right')).toEqual([100, 800, 800, 100]);
    expect(corners('left')).toEqual([0, 300, 300, 0]);
    expect(corners('both')).toEqual([0, 800, 800, 0]);
  });

  it('draws the annotation and the tag so that a click catches them: selected, moved, retyped or deleted', () => {
    const note = figuresOf('simpleAnnotation', { overlay: { extendData: 'Sommet' }, coordinates: [{ x: 120, y: 200 }] });
    expect(texts(note)).toEqual(['Sommet']);
    expect(note.some((f) => (f as { ignoreEvent?: boolean }).ignoreEvent)).toBe(false);
    expect(registered.get('simpleAnnotation')!.needDefaultPointFigure).toBe(true);
    const tag = figuresOf('simpleTag', { overlay: { points: [{ value: 150 }] }, coordinates: [{ x: 120, y: 200 }] });
    expect(tag).toEqual([{ type: 'line', attrs: { coordinates: [{ x: 0, y: 200 }, { x: 800, y: 200 }] } }]);
    expect(registered.get('simpleTag')!.needDefaultPointFigure).toBe(true);
  });

  it('writes a text on a line, at its start, middle or end, above or below, and in a rectangle where asked', () => {
    const at = (tool: string, look: object, coordinates: { x: number; y: number }[]) =>
      figuresOf(tool, { overlay: { extendData: look, points: coordinates.map(() => ({})) }, coordinates }).find((f) => f.type === 'text') as unknown as
        | { attrs: { x: number; y: number; text: string; align: string; baseline: string } }
        | undefined;
    const ray = at('horizontalRayLine', { text: 'Support', textAlign: 'right', textPosition: 'below' }, [{ x: 120, y: 80 }]);
    // Along the stretch drawn, to the pane's right edge.
    expect(ray?.attrs).toMatchObject({ x: 794, y: 86, text: 'Support', align: 'right', baseline: 'top' });
    const arrow = at('arrow', { text: 'Cassure', textAlign: 'center', textPosition: 'above' }, [{ x: 100, y: 200 }, { x: 300, y: 100 }]);
    expect(arrow?.attrs).toMatchObject({ x: 200, y: 144, align: 'center', baseline: 'bottom' });
    expect(at('arrow', { text: '', textAlign: 'center', textPosition: 'above' }, [{ x: 100, y: 200 }, { x: 300, y: 100 }])).toBeUndefined();
    const zone = at('rect', { extend: 'none', text: 'Zone', textAlign: 'left', textBaseline: 'top' }, [{ x: 100, y: 50 }, { x: 300, y: 150 }]);
    expect(zone?.attrs).toMatchObject({ x: 106, y: 56, text: 'Zone', align: 'left', baseline: 'top' });
  });

  it('draws a horizontal ray from its one point to the right edge', () => {
    const ray = figuresOf('horizontalRayLine', { overlay: {}, coordinates: [{ x: 120, y: 80 }] });
    expect(ray).toEqual([{ type: 'line', attrs: { coordinates: [{ x: 120, y: 80 }, { x: 800, y: 80 }] } }]);
    expect(registered.get('horizontalRayLine')!.totalStep).toBe(2);
  });

  it("draws Elliott's waves: the path, each turn named above a top and below a bottom, all in the wave's colour", () => {
    // A rising impulse: 100, 120, 110, 150, 135, 160 (the y axis runs down).
    const prices = [100, 120, 110, 150, 135, 160];
    const coordinates = prices.map((p, i) => ({ x: i * 20, y: 400 - p }));
    const impulse = figuresOf('elliottImpulse', { overlay: { points: prices.map((value) => ({ value })) }, coordinates });
    expect(impulse[0]).toMatchObject({ type: 'line' });
    expect(texts(impulse)).toEqual(['(1)', '(2)', '(3)', '(4)', '(5)']);
    const styled = (figures: Figure[]) => figures.filter((f) => f.type === 'text') as unknown as { attrs: { baseline: string }; styles: { color: string } }[];
    const baselines = styled(impulse).map((f) => f.attrs.baseline);
    expect(baselines).toEqual(['bottom', 'top', 'bottom', 'top', 'bottom']);
    expect(styled(impulse).every((f) => f.styles.color === tokens['series-4'])).toBe(true);
    // Wave 4 down to 115, into wave 1's range (100 to 120): no rule shown, the count is the trader's.
    const overlapping = [100, 120, 110, 150, 115, 160];
    const crossed = figuresOf('elliottImpulse', { overlay: { points: overlapping.map((value) => ({ value })) }, coordinates: overlapping.map((p, i) => ({ x: i * 20, y: 400 - p })) });
    expect(styled(crossed).every((f) => f.styles.color === tokens['series-4'])).toBe(true);
    // While drawing, the turns placed so far; the corrections and combinations named after their own waves.
    expect(texts(figuresOf('elliottCorrection', { overlay: { points: [] }, coordinates: coordinates.slice(0, 3) }))).toEqual(['(A)', '(B)']);
    expect(texts(figuresOf('elliottTripleCombo', { overlay: { points: [] }, coordinates }))).toEqual(['(W)', '(X)', '(Y)', '(X)', '(Z)']);
    expect(figuresOf('elliottTriangle', { overlay: { points: [] }, coordinates: coordinates.slice(0, 1) })).toEqual([]);
  });

  it('draws a wave in its own look: its degree names the turns, its colour and width, its path hidden', () => {
    const coordinates = [100, 120, 110].map((p, i) => ({ x: i * 20, y: 400 - p }));
    const look = { degree: 'primary', color: '#2962ff', width: 2, line: true };
    const drawn = figuresOf('elliottCorrection', { overlay: { points: [], extendData: look }, coordinates });
    expect(drawn[0]).toMatchObject({ type: 'line', styles: { color: '#2962ff', size: 2 } });
    expect(texts(drawn)).toEqual(['Ⓐ', 'Ⓑ']);
    const bare = figuresOf('elliottCorrection', { overlay: { points: [], extendData: { ...look, line: false } }, coordinates });
    expect(bare.map((f) => f.type)).toEqual(['text', 'text']);
    // Without its path, a wave is caught by its names.
    expect(bare.every((f) => (f as { ignoreEvent?: boolean }).ignoreEvent === false)).toBe(true);
  });

  it("names a wave's turns after its degree, as Frost and Prechter do", () => {
    const named = (degree: Parameters<typeof elliottLabel>[0]) => [elliottLabel(degree, '3'), elliottLabel(degree, 'B')];
    expect(named('grandSupercycle')).toEqual(['[III]', '[b]']);
    expect(named('supercycle')).toEqual(['(III)', '(b)']);
    expect(named('cycle')).toEqual(['III', 'b']);
    expect(named('primary')).toEqual(['③', 'Ⓑ']);
    expect(named('intermediate')).toEqual(['(3)', '(B)']);
    expect(named('minor')).toEqual(['3', 'B']);
    expect(named('minute')).toEqual(['((iii))', '((b))']);
    expect(named('minuette')).toEqual(['(iii)', '(b)']);
    expect(named('subminuette')).toEqual(['iii', 'b']);
    expect([elliottLabel('primary', '5'), elliottLabel('primary', 'Z')]).toEqual(['⑤', 'Ⓩ']);
  });


  it('draws a retracement and an extension with their levels, ratios and prices, a path alone while drawing', () => {
    const retracement = figuresOf(FIB_RETRACEMENT, { chart: chart(), yAxis, overlay: { points: [{ value: 100 }, { value: 200 }] }, coordinates: [{ x: 100, y: 300 }, { x: 300, y: 200 }] });
    const shown = DEFAULT_FIB.retracement.levels.filter((l) => l.visible).length;
    expect(retracement.filter((f) => f.type === 'line')).toHaveLength(shown + 1);
    expect(texts(retracement).some((t) => t!.includes('(161,80)') || t!.includes('(150,00)'))).toBe(true);
    const drawing = figuresOf(FIB_EXTENSION, { chart: chart(), yAxis, overlay: { points: [{ value: 100 }, { value: 200 }] }, coordinates: [{ x: 100, y: 300 }, { x: 300, y: 200 }] });
    expect(drawing).toHaveLength(1);
    const extension = figuresOf(FIB_EXTENSION, {
      chart: chart(),
      yAxis,
      overlay: { points: [{ value: 100 }, { value: 200 }, { value: 150 }] },
      coordinates: [{ x: 100, y: 300 }, { x: 300, y: 200 }, { x: 400, y: 250 }],
    });
    expect(extension.filter((f) => f.type === 'line').length).toBeGreaterThan(2);
    // The path A-B-C catches the pointer: A and B, left of the levels, can be grabbed again.
    expect(extension[0]).toMatchObject({ type: 'line', attrs: { coordinates: [{ x: 100 }, { x: 300 }, { x: 400 }] } });
    expect((extension[0] as { ignoreEvent?: boolean }).ignoreEvent).toBeUndefined();
    const bare = { ...DEFAULT_FIB.retracement, ratios: false, prices: false, fill: true };
    const unlabelled = figuresOf(FIB_RETRACEMENT, { chart: chart(), yAxis, overlay: { points: [{ value: 100 }, { value: 200 }], extendData: bare }, coordinates: [{ x: 100, y: 300 }, { x: 300, y: 200 }] });
    expect(texts(unlabelled)).toEqual([]);
    expect(unlabelled.some((f) => f.type === 'rect')).toBe(true);
  });
});

describe('drawing tools, at their edges', () => {
  registerDrawingOverlays(tokens);
  const chart = (data: { timestamp: number; close?: number }[] = [], precision: number | null = 2) => ({
    getSymbol: () => (precision === null ? null : { pricePrecision: precision }),
    getDataList: () => data,
    getOverlays: () => [],
  });
  const yAxis = { convertToPixel: (price: number) => 400 - price };
  type Line = { type?: string; attrs: { coordinates: { x: number; y: number }[] } };
  const lines = (figures: Figure[]) => figures.filter((f) => f.type === 'line') as unknown as Line[];
  const textAt = (tool: string, look: object, coordinates: { x: number; y: number }[]) =>
    figuresOf(tool, { overlay: { extendData: look, points: coordinates.map(() => ({})) }, coordinates }).find((f) => f.type === 'text') as unknown as
      | { attrs: { x: number; y: number; text: string; align: string; baseline: string } }
      | undefined;

  it("writes a line's text at its left end below it, and reads the ends left to right whichever was drawn first", () => {
    const left = textAt('segment', { text: 'Base', textAlign: 'left', textPosition: 'below' }, [{ x: 100, y: 200 }, { x: 300, y: 100 }]);
    expect(left?.attrs).toMatchObject({ x: 106, y: 206, align: 'left', baseline: 'top' });
    // Drawn from right to left: the left end is still the second point.
    const reversed = textAt('segment', { text: 'Base', textAlign: 'left', textPosition: 'above' }, [{ x: 300, y: 100 }, { x: 100, y: 200 }]);
    expect(reversed?.attrs).toMatchObject({ x: 106, y: 194, baseline: 'bottom' });
    const right = textAt('segment', { text: 'Base', textAlign: 'right', textPosition: 'above' }, [{ x: 300, y: 100 }, { x: 100, y: 200 }]);
    expect(right?.attrs).toMatchObject({ x: 294, y: 94 });
  });

  it('writes no text on a line whose look is not a line look, and keeps the line', () => {
    const figures = figuresOf('segment', { overlay: { extendData: { bogus: true }, points: [{}, {}] }, coordinates: [{ x: 100, y: 200 }, { x: 300, y: 100 }] });
    expect(figures.map((f) => f.type)).toEqual(['line']);
  });

  it('places a rectangle’s text at its right bottom or its centre, whichever corner was drawn first', () => {
    // b above and left of a: top is 50, bottom 150, left 100, right 300.
    const corners = [{ x: 300, y: 150 }, { x: 100, y: 50 }];
    expect(textAt('rect', { extend: 'none', text: 'Zone', textAlign: 'right', textBaseline: 'bottom' }, corners)?.attrs).toMatchObject({ x: 294, y: 144, align: 'right', baseline: 'bottom' });
    expect(textAt('rect', { extend: 'none', text: 'Zone', textAlign: 'center', textBaseline: 'middle' }, corners)?.attrs).toMatchObject({ x: 200, y: 100, align: 'center', baseline: 'middle' });
    // Prolonged to the right: the right-aligned text follows the edge.
    expect(textAt('rect', { extend: 'right', text: 'Zone', textAlign: 'right', textBaseline: 'top' }, corners)?.attrs).toMatchObject({ x: 794, y: 56 });
    expect(textAt('rect', { extend: 'none', text: '', textAlign: 'right', textBaseline: 'top' }, corners)).toBeUndefined();
  });

  it('says a measure’s duration in minutes, whole hours, hours and minutes, or days, whichever way it was drawn', () => {
    const data = [{ timestamp: 0 }];
    const duration = (ms: number) => texts(figuresOf('priceRange', { chart: chart(data), overlay: { points: [{ value: 100, timestamp: ms }, { value: 101, timestamp: 0 }] }, coordinates: [{ x: 10, y: 300 }, { x: 60, y: 299 }] }))[1]!.replace(/.*, /, '');
    const MIN = 60_000;
    expect(duration(59 * MIN)).toBe('59 min');
    expect(duration(60 * MIN)).toBe('1 h');
    expect(duration(5 * 60 * MIN)).toBe('5 h');
    expect(duration(23 * 60 * MIN + 59 * MIN)).toBe('23 h 59');
    expect(duration(5 * 60 * MIN + 5 * MIN)).toBe('5 h 05');
    expect(duration(24 * 60 * MIN)).toBe('1 j');
    expect(duration(0)).toBe('0 min');
    // Whole days, rounded.
    expect(duration(2 * 24 * 60 * MIN + 11 * 60 * MIN)).toBe('2 j');
    expect(duration(2 * 24 * 60 * MIN + 13 * 60 * MIN)).toBe('3 j');
  });

  it('measures nothing before its second point or without its prices, and counts the bars from the timestamps read back', () => {
    const data = Array.from({ length: 10 }, (_, i) => ({ timestamp: i * 3_600_000 }));
    expect(figuresOf('priceRange', { chart: chart(data), overlay: { points: [{ value: 100 }] }, coordinates: [{ x: 10, y: 300 }] })).toEqual([]);
    expect(figuresOf('priceRange', { chart: chart(data), overlay: { points: [{}, { value: 110 }] }, coordinates: [{ x: 10, y: 300 }, { x: 60, y: 290 }] })).toEqual([]);
    // A point without a timestamp nor an index lands past the last bar: no bar matches.
    const unplaced = { points: [{ value: 100 }, { value: 110, timestamp: 2 * 3_600_000 }] };
    expect(texts(figuresOf('priceRange', { chart: chart(data), overlay: unplaced, coordinates: [{ x: 10, y: 300 }, { x: 60, y: 290 }] }))[1]).toMatch(/^3 bougies/);
    // A falling move bears no plus, and a one-bar move is said in the singular.
    const down = { points: [{ value: 100, timestamp: 0, dataIndex: 0 }, { value: 95, timestamp: 3_600_000, dataIndex: 1 }] };
    expect(texts(figuresOf('priceRange', { chart: chart(data), overlay: down, coordinates: [{ x: 10, y: 300 }, { x: 60, y: 305 }] })).map((t) => t!.replace(/\s/g, ' '))).toEqual(['-5,00 (-5 %)', '1 bougie, 1 h']);
  });

  it('tags the axis with the note, or the price to the stock’s precision, on the side the axis reads from', () => {
    const tag = (args: Record<string, unknown>) => figuresOf('simpleTag', args, 'createYAxisFigures');
    const base = { chart: chart([], 3), overlay: { points: [{ value: 150.1234 }], extendData: '' }, coordinates: [{ x: 120, y: 200 }] };
    expect(tag(base)).toEqual([{ type: 'text', attrs: { x: 800, y: 200, text: '150,123', align: 'right', baseline: 'middle' } }]);
    expect(tag({ ...base, overlay: { ...base.overlay, extendData: 'Pivot' } })[0]!.attrs.text).toBe('Pivot');
    expect(tag({ ...base, yAxis: { isFromZero: () => true } })[0]!.attrs).toMatchObject({ x: 0, align: 'left' });
    expect(tag({ ...base, yAxis: { isFromZero: () => false } })[0]!.attrs).toMatchObject({ x: 800, align: 'right' });
    // Before the stock's tick is known: two decimals.
    expect(tag({ ...base, chart: chart([], null) })[0]!.attrs.text).toBe('150,12');
    expect(tag({ ...base, overlay: { points: [] } })[0]!.attrs.text).toBe('');
    expect(tag({ ...base, coordinates: [] })).toEqual([]);
    expect(figuresOf('simpleTag', { ...base, coordinates: [] })).toEqual([]);
  });

  it('draws an annotation with an empty text when its note is not one, and nothing without its point', () => {
    expect(figuresOf('simpleAnnotation', { overlay: { extendData: { not: 'text' } }, coordinates: [{ x: 120, y: 200 }] }).at(-1)!.attrs).toMatchObject({ text: '', x: 120, y: 200 - 6 - 50 - 5 });
    expect(figuresOf('simpleAnnotation', { overlay: {}, coordinates: [] })).toEqual([]);
  });

  it('points the arrow’s head along its line', () => {
    const [, head] = figuresOf('arrow', { overlay: {}, coordinates: [{ x: 0, y: 0 }, { x: 100, y: 0 }] }) as unknown as Line[];
    expect(head!.attrs.coordinates).toEqual([{ x: 100, y: 0 }, { x: 90, y: -4 }, { x: 90, y: 4 }]);
    const [, up] = figuresOf('arrow', { overlay: {}, coordinates: [{ x: 0, y: 100 }, { x: 0, y: 0 }] }) as unknown as Line[];
    expect(up!.attrs.coordinates.map((c) => [Math.round(c.x), Math.round(c.y)])).toEqual([[0, 0], [-4, 10], [4, 10]]);
  });

  it('draws a pitchfork: nothing before its second point, a path while drawing, the median and the tines once planted', () => {
    expect(figuresOf('pitchfork', { overlay: {}, coordinates: [{ x: 100, y: 300 }] })).toEqual([]);
    const drawing = figuresOf('pitchfork', { overlay: {}, coordinates: [{ x: 100, y: 300 }, { x: 200, y: 100 }] });
    expect(drawing).toHaveLength(1);
    expect(drawing[0]).toMatchObject({ type: 'line', styles: { style: 'dashed' }, attrs: { coordinates: [{ x: 100, y: 300 }, { x: 200, y: 100 }] } });
    const planted = figuresOf('pitchfork', { overlay: {}, coordinates: [{ x: 100, y: 300 }, { x: 200, y: 100 }, { x: 300, y: 200 }] });
    expect(planted.map((f) => f.type)).toEqual(['line', 'line', 'line', 'line']);
    // The pivot to the middle of the swings (250, 150): slope -1, run to the right edge.
    expect((planted[1] as unknown as Line).attrs.coordinates).toEqual([{ x: 100, y: 300 }, { x: 800, y: -400 }]);
    expect((planted[0] as unknown as Line).attrs.coordinates).toEqual([{ x: 200, y: 100 }, { x: 300, y: 200 }]);
    // Schiff starts its median halfway to the second point; modified Schiff at the pivot's time, halfway in price.
    expect((figuresOf('schiffPitchfork', { overlay: {}, coordinates: [{ x: 100, y: 300 }, { x: 200, y: 100 }, { x: 300, y: 200 }] })[1] as unknown as Line).attrs.coordinates[0]).toEqual({ x: 150, y: 200 });
    expect((figuresOf('modifiedSchiffPitchfork', { overlay: {}, coordinates: [{ x: 100, y: 300 }, { x: 200, y: 100 }, { x: 300, y: 200 }] })[1] as unknown as Line).attrs.coordinates[0]).toEqual({ x: 100, y: 200 });
  });

  it('draws a pitchfork whose median stands vertical as its path alone, and one pointing left to the left edge', () => {
    const vertical = figuresOf('pitchfork', { overlay: {}, coordinates: [{ x: 200, y: 300 }, { x: 100, y: 100 }, { x: 300, y: 100 }] });
    expect(vertical).toHaveLength(1);
    expect((vertical[0] as unknown as Line).attrs.coordinates).toHaveLength(3);
    const leftward = figuresOf('pitchfork', { overlay: {}, coordinates: [{ x: 600, y: 300 }, { x: 500, y: 100 }, { x: 300, y: 200 }] });
    expect((leftward[1] as unknown as Line).attrs.coordinates[1]!.x).toBe(0);
  });

  it('draws the regression channel: a path while the closes are not at hand, the fit and its parallels when they are', () => {
    const closes = [100, 102, 101, 104, 105];
    const data = closes.map((close, i) => ({ timestamp: i, close }));
    const xAxis = { convertToPixel: (i: number) => i * 100 };
    const full = { chart: chart(data), xAxis, yAxis, overlay: { points: [{ dataIndex: 0 }, { dataIndex: 4 }] }, coordinates: [{ x: 0, y: 300 }, { x: 400, y: 295 }] };
    expect(figuresOf('regressionChannel', { ...full, coordinates: [{ x: 0, y: 300 }] })).toEqual([]);
    const path = { type: 'line', styles: { style: 'dashed' }, attrs: { coordinates: [{ x: 0, y: 300 }, { x: 400, y: 295 }] } };
    expect(figuresOf('regressionChannel', { ...full, xAxis: undefined })).toMatchObject([path]);
    expect(figuresOf('regressionChannel', { ...full, overlay: { points: [{}, { dataIndex: 4 }] } })).toMatchObject([path]);
    expect(figuresOf('regressionChannel', { ...full, chart: chart([]) })).toMatchObject([path]);
    // Both points on the same bar: one close fits nothing.
    expect(figuresOf('regressionChannel', { ...full, overlay: { points: [{ dataIndex: 2 }, { dataIndex: 2 }] } })).toMatchObject([path]);
    const drawn = figuresOf('regressionChannel', full);
    expect(drawn.map((f) => f.type)).toEqual(['polygon', 'line', 'line', 'line', 'text']);
    const [, centre, upper, lower] = drawn as unknown as Line[];
    // Slope 1.2 from 100: the fit runs from 100 to 104.8, the parallels two deviations either side.
    expect(centre!.attrs.coordinates.map((c) => [c.x, Number((400 - c.y).toFixed(2))])).toEqual([[0, 100], [400, 104.8]]);
    expect(upper!.attrs.coordinates[0]!.y).toBeLessThan(centre!.attrs.coordinates[0]!.y);
    expect(lower!.attrs.coordinates[0]!.y).toBeGreaterThan(centre!.attrs.coordinates[0]!.y);
    expect(texts(drawn)[0]).toBe('R² 0,84');
    // Points drawn past the data, or in the other order: clamped and sorted.
    const clamped = figuresOf('regressionChannel', { ...full, overlay: { points: [{ dataIndex: 9 }, { dataIndex: -3 }] } }) as unknown as Line[];
    expect(clamped[1]!.attrs.coordinates.map((c) => c.x)).toEqual([0, 400]);
  });

  it('draws a retracement’s levels in ratio on a logarithmic axis, in price on a linear one', () => {
    const logAxis = { ...yAxis, name: 'logarithm' };
    const args = (axis: object) => ({ chart: chart(), yAxis: axis, overlay: { points: [{ value: 10 }, { value: 40 }], extendData: { ...DEFAULT_FIB.retracement, fill: false, ratios: false } }, coordinates: [{ x: 100, y: 390 }, { x: 300, y: 360 }] });
    expect(texts(figuresOf(FIB_RETRACEMENT, args(yAxis)))).toContain('(25,00)');
    expect(texts(figuresOf(FIB_RETRACEMENT, args(logAxis)))).toContain('(20,00)');
    expect(texts(figuresOf(FIB_RETRACEMENT, args(logAxis)))).not.toContain('(25,00)');
  });

  it('draws no retracement without its prices or its axis, and takes the default look when the drawing carries none', () => {
    const coordinates = [{ x: 100, y: 300 }, { x: 300, y: 200 }];
    expect(figuresOf(FIB_RETRACEMENT, { chart: chart(), yAxis, overlay: { points: [{ value: 100 }, {}] }, coordinates })).toEqual([]);
    expect(figuresOf(FIB_RETRACEMENT, { chart: chart(), overlay: { points: [{ value: 100 }, { value: 200 }] }, coordinates })).toEqual([]);
    expect(figuresOf(FIB_RETRACEMENT, { chart: chart(), yAxis, overlay: { points: [{ value: 100 }, { value: 200 }] }, coordinates: [{ x: 100, y: 300 }] })).toEqual([]);
    const shown = DEFAULT_FIB.retracement.levels.filter((l) => l.visible).length;
    const bare = figuresOf(FIB_RETRACEMENT, { chart: chart(), yAxis, overlay: { points: [{ value: 100 }, { value: 200 }], extendData: 'not a look' }, coordinates });
    expect(bare.filter((f) => f.type === 'rect')).toHaveLength(shown - 1);
    expect(bare.filter((f) => f.type === 'line')).toHaveLength(shown + 1);
  });

  it('writes each level’s ratio alone, its price alone, or both, and keeps a one-pixel line crisp', () => {
    const coordinates = [{ x: 100, y: 300 }, { x: 300, y: 200 }];
    const one = { ...DEFAULT_FIB.retracement, levels: [{ value: 0.5, color: '#4caf50', visible: true }, { value: 9, color: '#4caf50', visible: false }], fill: false };
    const drawn = (patch: Partial<typeof one>) => figuresOf(FIB_RETRACEMENT, { chart: chart(), yAxis, overlay: { points: [{ value: 100 }, { value: 200 }], extendData: { ...one, ...patch } }, coordinates });
    expect(texts(drawn({}))).toEqual(['0,5 (150,00)']);
    expect(texts(drawn({ prices: false }))).toEqual(['0,5']);
    expect(texts(drawn({ ratios: false }))).toEqual(['(150,00)']);
    expect(texts(drawn({ ratios: false, prices: false }))).toEqual([]);
    // The level at 150 lies at y = 250: a one-pixel line sits on the half pixel, a two-pixel one on the whole.
    expect(lines(drawn({ width: 1 }))[1]!.attrs.coordinates[0]!.y).toBe(250.5);
    expect(lines(drawn({ width: 2 }))[1]!.attrs.coordinates[0]!.y).toBe(250);
    // The label sits left of the drawing's own left point, prolonged or not.
    expect(drawn({ extend: 'both' }).find((f) => f.type === 'text')!.attrs.x).toBe(94);
    expect(lines(drawn({ extend: 'both' }))[1]!.attrs.coordinates.map((c) => c.x)).toEqual([0, 800]);
  });

  it('projects an extension’s levels from C over the longer of the two legs, in ratio on a logarithmic axis', () => {
    const coordinates = [{ x: 100, y: 300 }, { x: 300, y: 200 }, { x: 350, y: 250 }];
    const look = { ...DEFAULT_FIB.extension, levels: [{ value: 1, color: '#787b86', visible: true }], fill: false, ratios: false };
    const level = (axis: object) => figuresOf(FIB_EXTENSION, { chart: chart(), yAxis: axis, overlay: { points: [{ value: 10 }, { value: 40 }, { value: 20 }], extendData: look }, coordinates });
    // A to B is 30: the level at 1 lies 30 over C on a linear axis, four times C on a logarithmic one.
    expect(texts(level(yAxis))).toEqual(['(50,00)']);
    expect(texts(level({ ...yAxis, name: 'logarithm' }))).toEqual(['(80,00)']);
    // The levels run from C over the longer leg (A to B, 200 px).
    expect(lines(level(yAxis))[1]!.attrs.coordinates.map((c) => c.x)).toEqual([350, 550]);
    expect(figuresOf(FIB_EXTENSION, { chart: chart(), yAxis, overlay: { points: [{ value: 10 }] }, coordinates: [{ x: 100, y: 300 }] })).toEqual([]);
    // Three points but no axis yet, or a price missing: the path alone.
    expect(figuresOf(FIB_EXTENSION, { chart: chart(), overlay: { points: [{ value: 10 }, { value: 40 }, { value: 20 }] }, coordinates })).toHaveLength(1);
    expect(figuresOf(FIB_EXTENSION, { chart: chart(), yAxis, overlay: { points: [{ value: 10 }, { value: 40 }, {}] }, coordinates })).toHaveLength(1);
  });

  it("stacks a wave's names outward from a smaller degree's at the same turn, and ignores waves hidden, on another pane or not Elliott's", () => {
    const prices = [100, 120, 110];
    const timestamps = [1, 2, 3];
    const points = prices.map((value, i) => ({ value, timestamp: timestamps[i] }));
    const coordinates = prices.map((p, i) => ({ x: i * 20, y: 400 - p }));
    const other = (patch: Record<string, unknown>) => ({ id: 'w2', name: 'elliottImpulse', visible: true, paneId: 'candle_pane', points, extendData: { ...DEFAULT_ELLIOTT, degree: 'minor' }, ...patch });
    const labelsOf = (others: object[]) =>
      figuresOf('elliottCorrection', {
        chart: { ...chart(), getOverlays: () => others },
        yAxis,
        overlay: { id: 'w1', groupId: 'g', paneId: 'candle_pane', points, extendData: { ...DEFAULT_ELLIOTT, degree: 'intermediate' } },
        coordinates,
      })
        .filter((f) => f.type === 'text')
        .map((f) => f.attrs.y!);
    const alone = labelsOf([]);
    expect(alone).toEqual([280 - 6, 290 + 6]);
    // A minor wave names the same turns: ours, of a larger degree, move out a line.
    const line = 11 + 1 + 4 + 3;
    expect(labelsOf([other({})])).toEqual([280 - 6 - line, 290 + 6 + line]);
    expect(labelsOf([other({ visible: false })])).toEqual(alone);
    expect(labelsOf([other({ paneId: 'pane_rsi' })])).toEqual(alone);
    expect(labelsOf([other({ name: 'segment' })])).toEqual(alone);
    expect(labelsOf([other({ id: 'w1' })])).toEqual(alone);
    // The other wave's turns without a price or a time name nothing.
    expect(labelsOf([other({ points: points.map((p) => ({ ...p, timestamp: undefined })) })])).toEqual(alone);
    // A turn without a price names nothing, nor does the one after it, whose side cannot be told.
    expect(labelsOf([other({ points: [points[0], { ...points[1], value: undefined }, points[2]] })])).toEqual(alone);
    // Our own turns without a time stay where they are.
    const untimed = figuresOf('elliottCorrection', { chart: { ...chart(), getOverlays: () => [other({})] }, yAxis, overlay: { id: 'w1', paneId: 'candle_pane', points: prices.map((value) => ({ value })) }, coordinates });
    expect(untimed.filter((f) => f.type === 'text').map((f) => f.attrs.y)).toEqual(alone);
  });

  it('draws the anchored VWAP nothing without its time, its axes, bars after its anchor or the anchor on screen', () => {
    const bars = [1, 2, 3].map((timestamp) => ({ timestamp, high: 10, low: 8, close: 9, volume: 100 }));
    const axis = { convertToPixel: (v: number) => v };
    const anchored = (range: { from: number; to: number }, data = bars) => ({ getDataList: () => data, getVisibleRange: () => range });
    const draw = (args: Record<string, unknown>) => figuresOf('anchoredVwap', { chart: anchored({ from: 0, to: 3 }), xAxis: axis, yAxis: axis, overlay: { points: [{ timestamp: 2 }] }, ...args });
    expect(draw({ overlay: { points: [{}] } })).toEqual([]);
    expect(draw({ xAxis: undefined })).toEqual([]);
    expect(draw({ yAxis: undefined })).toEqual([]);
    expect(draw({ overlay: { points: [{ timestamp: 9 }] } })).toEqual([]);
    // Scrolled so that the screen ends before the anchor.
    expect(draw({ chart: anchored({ from: 0, to: 1 }) })).toEqual([]);
    // Scrolled past the anchor: the line starts a bar before the screen, not at the anchor.
    const scrolled = draw({ chart: anchored({ from: 2, to: 3 }), overlay: { points: [{ timestamp: 1 }] } });
    expect((scrolled[0] as unknown as Line).attrs.coordinates.map((c) => c.x)).toEqual([1, 2]);
    // Both bands: a line and a name each side, twice.
    const banded = draw({ overlay: { points: [{ timestamp: 1 }], extendData: { bands: [1, 2] } } });
    expect(texts(banded)).toEqual(['VWAP ancré', '+1σ', '−1σ', '+2σ', '−2σ']);
    expect(lines(banded)).toHaveLength(5);
  });
});
