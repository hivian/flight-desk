// @vitest-environment jsdom
import { useEffect, useState } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Company, Drawing, Quote } from '../../../shared/schemas.ts';
import { tickRule } from '../../../shared/risk.ts';
import type { Tokens } from '../tokens.ts';

// The hooks that put the desk's state on the chart, against a chart that keeps its overlays in a map.
vi.mock('klinecharts', () => ({ registerOverlay: vi.fn(), registerIndicator: vi.fn(), registerFigure: vi.fn(), registerLocale: vi.fn(), getFigureClass: vi.fn(), utils: { calcTextWidth: (t: string) => t.length * 6 } }));
const { useSessionLine } = await import('./use-session-line.ts');
const { useCompanyEvents } = await import('./use-company-events.ts');
const { useOrderActions } = await import('./use-order-actions.ts');
const { usePlanOverlay, PLAN_ID, PLAN_LAYER } = await import('./use-plan-overlay.ts');
const { useAccountLines } = await import('./use-account-lines.ts');
const { useDrawings } = await import('./use-drawings.ts');
const { parseChartPrefs } = await import('./chart-prefs.ts');

type Kept = { id: string; groupId?: string; name?: string; points: { timestamp: number; value: number }[]; extendData?: unknown };
const fakeChart = (bars: { timestamp: number }[]) => {
  const overlays = new Map<string, Kept>();
  return {
    overlays,
    getDataList: () => bars,
    getOverlays: ({ id, groupId }: { id?: string; groupId?: string }) => [...overlays.values()].filter((o) => (id ? o.id === id : o.groupId === groupId)),
    createOverlay: (o: Kept) => void overlays.set(o.id, o),
    overrideOverlay: (o: Kept) => void overlays.set(o.id, { ...overlays.get(o.id)!, ...o }),
    removeOverlay: ({ id }: { id: string }) => void overlays.delete(id),
  };
};
const tokens = {} as Tokens;
const tickOf = tickRule({ minTick: 0.01, tickBands: [] } as never);
const day = (date: string) => Date.parse(`${date}T00:00:00Z`);

describe('chart hooks', () => {
  it("lays the trade tool's box under the other overlays, and keeps it there when hovered", () => {
    const chart = fakeChart([{ timestamp: day('2026-11-20') }]);
    renderHook(() =>
      usePlanOverlay(chart as never, tokens, 'AIR|1h', {
        plan: { side: 'LONG', entry: 152, stop: 149, target: 160 },
        sizing: { riskPct: 0.5, nav: 100_000, fxToBase: 1 },
        instrument: { minTick: 0.01, tickBands: [] } as never,
        locked: false,
        onPlanChange: vi.fn(),
        onSelectionChange: vi.fn(),
        onEdit: vi.fn(),
        onMoveStart: vi.fn(),
        info: { prices: true, amounts: true, r: true, percent: true, atr: true, adr: true, shares: true },
        currency: 'EUR',
        orderType: 'LMT',
        lastPrice: null,
        period: '1D',
      }),
    );
    const box = chart.overlays.get(PLAN_ID) as unknown as { zLevel: number; fixedZLevel: boolean };
    // Below the drawings (created from 0 up) and the order lines (1 000): what lies over the box takes the press.
    expect(box.zLevel).toBe(PLAN_LAYER);
    expect(box.zLevel).toBeLessThan(0);
    expect(box.fixedZLevel).toBe(true);
  });

  afterEach(() => vi.unstubAllGlobals());

  it('draws the pre-market line while the chart shows the regular session, moves it, and takes it off once the session opens', () => {
    const chart = fakeChart([{ timestamp: 1 }, { timestamp: 2 }]);
    const quote = (session: Quote['session'], last: number): Quote => ({ symbol: 'AIR', last, previousClose: 150, session });
    const { rerender } = renderHook((props: { quote: Quote | null }) => useSessionLine(chart as never, tokens, 'AIR|5m', { ...props, shown: 'regular', tickOf }), {
      initialProps: { quote: quote('pre', 153.2) },
    });
    expect(chart.overlays.get('session-line')).toMatchObject({ points: [{ timestamp: 2, value: 153.2 }], extendData: { tag: 'PRE', priceText: '153.20' } });
    rerender({ quote: quote('pre', 153.4) });
    expect(chart.overlays.get('session-line')!.points[0]!.value).toBe(153.4);
    rerender({ quote: quote('regular', 153.5) });
    expect(chart.overlays.has('session-line')).toBe(false);
  });

  it('marks the dividends and splits within the bars loaded, and takes off the ones no longer there', () => {
    const chart = fakeChart([{ timestamp: day('2026-01-02') }, { timestamp: day('2026-06-30') }]);
    const company = (dividends: Company['dividends']): Company => ({
      name: 'Airbus SE', sector: null, industry: null, country: null, employees: null, website: null, earnings: [], splits: [{ date: '2026-03-02', ratio: '4:1' }], dividends,
    });
    const { rerender } = renderHook((props: { company: Company | null }) => useCompanyEvents(chart as never, tokens, 'AIR|1D', props.company), {
      initialProps: { company: company([{ exDate: '2026-04-21', payDate: null, amount: 3.2 }, { exDate: '2025-04-15', payDate: null, amount: 2 }]) as Company | null },
    });
    const texts = () => [...chart.overlays.values()].map((o) => (o.extendData as { text: string }).text).sort();
    expect(texts()).toEqual(['D 3.20', 'S 4:1']);
    rerender({ company: company([]) });
    expect(texts()).toEqual(['S 4:1']);
    rerender({ company: null });
    expect(texts()).toEqual([]);
  });

  it("moves, cancels and merges the desk's orders, closes the position, and says each outcome a moment", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const asked: [string, string][] = [];
    let refuse = false;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        asked.push([init.method!, url]);
        return refuse ? new Response(JSON.stringify({ error: 'Order not found.' }), { status: 404 }) : new Response(null, { status: 204 });
      }),
    );
    const settled = vi.fn();
    const { result } = renderHook(() => useOrderActions('AIR', settled));
    act(() => result.current.confirmPrice('o1', 148.5));
    await waitFor(() => expect(result.current.outcome).toEqual({ ok: true, text: 'Order moved at IBKR.' }));
    expect(settled).toHaveBeenCalledWith('o1');
    act(() => result.current.cancel('o2'));
    act(() => result.current.merge('o3', 'o4', 44));
    act(() => result.current.closePosition());
    await waitFor(() => expect(result.current.outcome).toEqual({ ok: true, text: 'AIR position closed at market.' }));
    expect(asked).toEqual([
      ['PATCH', '/api/orders/o1'],
      ['DELETE', '/api/orders/o2'],
      ['POST', '/api/orders/o3/merge'],
      ['POST', '/api/positions/AIR/close'],
    ]);
    refuse = true;
    act(() => result.current.cancel('o9'));
    await waitFor(() => expect(result.current.outcome).toEqual({ ok: false, text: 'Order not found.' }));
    await act(async () => void (await vi.advanceTimersByTimeAsync(6_000)));
    expect(result.current.outcome).toBeNull();
    vi.useRealTimers();
  });
});

describe('the drawings', () => {
  // 29 Dec. 2026: drawn or shown first, hidden on the next render: a line of Hermes' still to be accepted flashed as the page opened.
  it('never draws one of Hermes’ that waits to be accepted, and shows it the moment it is', async () => {
    const line = (id: string, more: Partial<Drawing> = {}): Drawing => ({ id, symbol: 'AIR', tool: 'horizontalStraightLine', points: [{ timestamp: 1, value: 100 }], text: null, ...more });
    let saved = [line('mine'), line('his', { waiting: true }), line('put-away', { hidden: true })];
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(saved), { status: 200, headers: { 'content-type': 'application/json' } })));
    const chart = fakeChart([{ timestamp: 1 }]);
    const drawn: [string, unknown][] = [];
    const { createOverlay } = chart;
    chart.createOverlay = (overlay) => {
      drawn.push([overlay.id, (overlay as { visible?: boolean }).visible]);
      createOverlay(overlay);
    };
    const { overrideOverlay } = chart;
    chart.overrideOverlay = (change) => {
      if (change.id === 'his') drawn.push(['his', (change as { visible?: boolean }).visible]);
      overrideOverlay(change);
    };
    const all = chart.getOverlays;
    chart.getOverlays = (which) => (which ? all(which) : [...chart.overlays.values()]);
    const { drawing } = parseChartPrefs({});
    const events = { onSelectionChange: vi.fn(), onEditText: vi.fn(), onEditFib: vi.fn(), onEditElliott: vi.fn(), onEditRect: vi.fn(), onEditLine: vi.fn(), onEditVwap: vi.fn(), onUndoable: vi.fn() };
    const panes: string[] = [];
    const { result } = renderHook(() => {
      // As the desk does: what waits is told to the chart once the page has the list.
      const [kept, setKept] = useState<string[]>([]);
      const drawings = useDrawings(chart as never, 'AIR', drawing, panes, kept, events);
      const waiting = drawings.list.filter((d) => d.waiting).map((d) => d.id);
      useEffect(() => setKept(waiting), [waiting.join()]);
      return drawings;
    });
    await waitFor(() => expect(result.current.list).toHaveLength(3));
    expect(drawn.filter(([id]) => id !== 'his')).toEqual([['mine', true], ['put-away', false]]);
    const visible = (id: string) => (chart.overlays.get(id) as { visible?: boolean }).visible;
    expect([visible('mine'), visible('his')]).toEqual([true, false]);
    // Not even between two renders.
    expect(drawn.filter(([id, seen]) => id === 'his' && seen)).toEqual([]);

    saved = [line('mine'), line('his'), line('put-away', { hidden: true })];
    act(() => result.current.reload());
    await waitFor(() => expect(visible('his')).toBe(true));
    expect([visible('mine'), visible('put-away')]).toEqual([true, false]);
  });
});

describe('the trade tool’s box', () => {
  type Point = { timestamp: number; value: number; dataIndex?: number };
  type Box = Kept & {
    lock?: boolean;
    points: Point[];
    extendData: { figures: boolean; volatility: { atr: number | null; adr: number | null } };
    onSelected: (p: { chart: unknown }) => void;
    onDeselected: (p: { chart: unknown }) => void;
    onRemoved: () => void;
    onMouseEnter: (p: { chart: unknown }) => void;
    onMouseLeave: (p: { chart: unknown }) => void;
    onDoubleClick: () => void;
    onPressedMoveStart: (p: { overlay: { points: Point[] }; figure?: { key: string } }) => void;
    onPressedMoving: (p: { overlay: { points: Point[] } }) => void;
    onPressedMoveEnd: (p: { overlay: { points: Point[] } }) => void;
  };
  const plan = { side: 'LONG' as const, entry: 152, stop: 149, target: 160 };
  const instrument = { symbol: 'AIR', minTick: 0.01, tickBands: [] } as never;
  // Twenty-five daily bars, a range of two each: enough for the ATR and the ADR.
  const bars = Array.from({ length: 25 }, (_, i) => ({ timestamp: day('2026-10-01') + i * 86_400_000, open: 150, high: 151, low: 149, close: 150, volume: 1000 }));
  const spies = () => ({ onPlanChange: vi.fn(), onSelectionChange: vi.fn(), onEdit: vi.fn(), onMoveStart: vi.fn() });
  const options = (patch: Record<string, unknown> = {}) => ({
    plan,
    sizing: { riskPct: 0.5, nav: 100_000, fxToBase: 1 },
    instrument,
    locked: false,
    ...spies(),
    info: { prices: true, amounts: true, r: true, percent: true, atr: true, adr: true, shares: true },
    currency: 'EUR' as const,
    orderType: 'LMT' as const,
    lastPrice: null,
    period: '1D' as const,
    ...patch,
  });
  type Props = { plan: typeof plan | null; dataset: string | null; locked?: boolean; lastPrice?: number | null };
  const mount = (chart: ReturnType<typeof fakeChart>, initial: Props, handlers = spies()) => {
    const hook = renderHook((props: Props) => usePlanOverlay(chart as never, tokens, props.dataset, options({ ...handlers, plan: props.plan, locked: props.locked ?? false, lastPrice: props.lastPrice ?? null }) as never), { initialProps: initial });
    return { ...hook, handlers, box: () => chart.overlays.get(PLAN_ID) as Box | undefined };
  };

  it('draws the box at the last candle, takes it off when the plan goes, and draws it again on another dataset', () => {
    const chart = fakeChart(bars);
    const { rerender, box } = mount(chart, { plan, dataset: 'AIR|1D' });
    expect(box()!.points).toEqual([{ timestamp: bars[24]!.timestamp, value: 152 }, { timestamp: bars[24]!.timestamp, value: 149 }, { timestamp: bars[24]!.timestamp, value: 160 }]);
    expect(box()!.lock).toBe(false);
    rerender({ plan: null, dataset: 'AIR|1D' });
    expect(box()).toBeUndefined();
    rerender({ plan, dataset: 'AIR|1D' });
    expect(box()).toBeDefined();
    // Another unit: anchored again on its own last candle.
    bars.push({ ...bars[24]!, timestamp: bars[24]!.timestamp + 86_400_000 });
    rerender({ plan, dataset: 'AIR|1h' });
    expect(box()!.points[0]!.timestamp).toBe(bars[25]!.timestamp);
    bars.pop();
  });

  it('draws no box on a chart without candles, nor without a dataset', () => {
    expect(mount(fakeChart([]), { plan, dataset: 'AIR|1D' }).box()).toBeUndefined();
    expect(mount(fakeChart(bars), { plan, dataset: null }).box()).toBeUndefined();
  });

  it('shows its figures while hovered or selected, says when it is selected, and opens its settings on a double click', () => {
    const chart = fakeChart(bars);
    const { box, handlers } = mount(chart, { plan, dataset: 'AIR|1D' });
    expect(box()!.extendData.figures).toBe(false);
    act(() => box()!.onMouseEnter({ chart }));
    expect(box()!.extendData.figures).toBe(true);
    act(() => box()!.onMouseLeave({ chart }));
    expect(box()!.extendData.figures).toBe(false);
    act(() => box()!.onSelected({ chart }));
    expect(box()!.extendData.figures).toBe(true);
    expect(handlers.onSelectionChange).toHaveBeenLastCalledWith(true);
    act(() => box()!.onDeselected({ chart }));
    expect(box()!.extendData.figures).toBe(false);
    expect(handlers.onSelectionChange).toHaveBeenLastCalledWith(false);
    act(() => box()!.onDoubleClick());
    expect(handlers.onEdit).toHaveBeenCalledTimes(1);
    handlers.onSelectionChange.mockClear();
    act(() => box()!.onRemoved());
    expect(handlers.onSelectionChange).toHaveBeenCalledWith(false);
  });

  it('moves one level alone from its band, the whole plan from the box, every point kept at the anchor, and reports the plan on the tick', () => {
    const chart = fakeChart(bars);
    const { box, handlers } = mount(chart, { plan, dataset: 'AIR|1D' });
    const anchor = bars[24]!.timestamp;
    // klinecharts moves every point with the press: the band of the stop puts the others back.
    const dragged = () => ({ points: box()!.points.map((p) => ({ timestamp: anchor - 86_400_000, dataIndex: 3, value: p.value + 1.004 })) });
    act(() => box()!.onPressedMoveStart({ overlay: { points: box()!.points }, figure: { key: 'grab:stop' } }));
    expect(handlers.onMoveStart).toHaveBeenCalledTimes(1);
    const moving = dragged();
    act(() => box()!.onPressedMoving({ overlay: moving }));
    expect(handlers.onPlanChange).toHaveBeenLastCalledWith({ side: 'LONG', entry: 152, stop: 150, target: 160 });
    expect(moving.points.every((p) => p.timestamp === anchor && p.dataIndex === undefined)).toBe(true);
    act(() => box()!.onPressedMoveEnd({ overlay: dragged() }));
    expect(handlers.onPlanChange).toHaveBeenCalledTimes(2);
    // Grabbed by the box itself: every level moves.
    act(() => box()!.onPressedMoveStart({ overlay: { points: box()!.points } }));
    act(() => box()!.onPressedMoving({ overlay: dragged() }));
    expect(handlers.onPlanChange).toHaveBeenLastCalledWith({ side: 'LONG', entry: 153, stop: 150, target: 161 });
    // The entry's band moves the whole plan too, as the box does.
    act(() => box()!.onPressedMoveStart({ overlay: { points: box()!.points }, figure: { key: 'grab:entry' } }));
    act(() => box()!.onPressedMoving({ overlay: dragged() }));
    expect(handlers.onPlanChange).toHaveBeenLastCalledWith({ side: 'LONG', entry: 153, stop: 150, target: 161 });
  });

  it('redraws the box as the plan or the lock changes, its points from its anchor, never while it is dragged', () => {
    const chart = fakeChart(bars);
    const { rerender, box } = mount(chart, { plan, dataset: 'AIR|1D' });
    const anchor = bars[24]!.timestamp;
    rerender({ plan: { ...plan, stop: 148 }, dataset: 'AIR|1D', locked: true });
    expect(box()!.points[1]).toEqual({ timestamp: anchor, value: 148 });
    expect(box()!.lock).toBe(true);
    // Mid-drag, the points are the pointer's: the plan alone is redrawn.
    act(() => box()!.onPressedMoveStart({ overlay: { points: box()!.points }, figure: { key: 'grab:target' } }));
    const held = box()!.points;
    rerender({ plan: { ...plan, stop: 147 }, dataset: 'AIR|1D', locked: true });
    expect(box()!.points).toBe(held);
  });

  it('measures the stop and the target in ATR and ADR from the candles, once', async () => {
    const chart = fakeChart(bars);
    const { box } = mount(chart, { plan, dataset: 'AIR|1D' });
    await waitFor(() => expect(box()!.extendData.volatility.atr).not.toBeNull());
    // Every bar from 149 to 151: an ATR of 2, an ADR of two over a hundred and forty-nine percent, in price.
    expect(box()!.extendData.volatility.atr).toBeCloseTo(2);
    expect(box()!.extendData.volatility.adr).toBeCloseTo((151 / 149 - 1) * 150);
  });
});

describe('the account’s lines', () => {
  type Line = Kept & {
    lock?: boolean;
    zLevel?: number;
    points: { timestamp: number; value: number }[];
    extendData: { id: string; kind: string; price: number; orderId: string | null; alertId: string | null; preview: unknown; editable: boolean };
    onPressedMoveStart: (p: { overlay: { id: string } }) => void;
    onPressedMoving: (p: { overlay: unknown }) => void;
    onPressedMoveEnd: (p: { overlay: unknown }) => void;
    onClick: (p: { overlay: unknown; figure?: { key: string } }) => void;
    onDoubleClick: (p: { overlay: unknown }) => void;
  };
  const instrument = { symbol: 'AIR', minTick: 0.01, tickBands: [] } as never;
  const bars = [{ timestamp: day('2026-11-20') }];
  const order = (id: string, role: 'stop' | 'target' | 'entry', price: number, ownedByDesk = true) => ({ id, symbol: 'AIR', action: role === 'entry' ? 'BUY' : 'SELL', role, price, qty: 40, ownedByDesk, bracket: null });
  const account = (orders: unknown[] = [order('o1', 'stop', 149), order('o2', 'stop', 149.03), order('o3', 'target', 160), order('tws', 'stop', 148, false)]) =>
    ({ positions: [{ symbol: 'AIR', currency: 'EUR', qty: 40, avgCost: 152, marketPrice: 153, tracked: true }], orders, fxToBase: { EUR: 1, USD: 0.9, HKD: 0.11 }, baseCurrency: 'EUR' }) as never;
  const alert = { id: 'a1', symbol: 'AIR', currency: 'EUR', price: 158, direction: 'above', note: null, repeat: false } as never;
  const handlers = () => ({
    onOrderDrag: vi.fn(), onPreviewDrag: vi.fn(), onOrderConfirm: vi.fn(), onOrderDiscard: vi.fn(), onClosePosition: vi.fn(), onOrderEdit: vi.fn(), onOrderCancel: vi.fn(), onOrderMerge: vi.fn(), onAlertMove: vi.fn(), onAlertRemove: vi.fn(), onAlertEdit: vi.fn(),
  });
  type Props = { account: unknown; lastPrice?: number | null; orderDrafts?: Record<string, number>; previews?: unknown[]; alerts?: unknown[] };
  const mount = (initial: Props) => {
    // Ten pixels a unit of price: o1 and o2, three cents apart, lie on one pixel; o1 and the TWS stop ten pixels apart.
    const chart = { ...fakeChart(bars), convertToPixel: (points: { value: number }[]) => [{ y: 4000 - points[0]!.value * 10 }] };
    const on = handlers();
    const hook = renderHook((props: Props) => useAccountLines(chart as never, tokens, 'AIR|1D', { instrument, account: props.account as never, lastPrice: props.lastPrice ?? 153, orderDrafts: props.orderDrafts ?? {}, previews: (props.previews ?? []) as never, alerts: (props.alerts ?? []) as never, ...on }), { initialProps: initial });
    const line = (id: string) => chart.overlays.get(`account:${id}`) as Line | undefined;
    return { ...hook, chart, on, line, ids: () => [...chart.overlays.keys()].sort() };
  };

  it('draws a line per position, order and alert at the last candle, over the plan, the ones not the desk’s locked, and takes them off with the account', () => {
    const { rerender, ids, line } = mount({ account: account(), alerts: [alert] });
    expect(ids()).toEqual(['account:alert-a1', 'account:order-o1', 'account:order-o2', 'account:order-o3', 'account:order-tws', 'account:position']);
    expect(line('order-o1')).toMatchObject({ groupId: 'account', zLevel: Number.MAX_SAFE_INTEGER, fixedZLevel: true, lock: false, points: [{ timestamp: bars[0]!.timestamp, value: 149 }] });
    expect(line('order-tws')!.lock).toBe(true);
    expect(line('position')!.lock).toBe(true);
    // The orders gone are taken off, the ones kept redrawn in place.
    rerender({ account: account([order('o1', 'stop', 149.5)]), alerts: [] });
    expect(ids()).toEqual(['account:order-o1', 'account:position']);
    expect(line('order-o1')!.points[0]!.value).toBe(149.5);
    rerender({ account: null });
    expect(ids()).toEqual([]);
  });

  it('draws a dragged order at its draft price, and leaves the line held alone while the account changes', () => {
    const { rerender, line } = mount({ account: account() });
    rerender({ account: account(), orderDrafts: { o1: 150 } });
    expect(line('order-o1')!.points[0]!.value).toBe(150);
    act(() => line('order-o3')!.onPressedMoveStart({ overlay: { id: 'account:order-o3' } }));
    rerender({ account: account([order('o3', 'target', 165)]) });
    expect(line('order-o3')!.points[0]!.value).toBe(160);
  });

  it('reports a dropped order at its price on the tick, a preview as it moves, an alert where it lands', () => {
    const preview = { leg: 'stop', kind: 'stop', price: 147, label: 'Stop' };
    const { line, on } = mount({ account: account(), previews: [preview], alerts: [alert] });
    const dropAt = (id: string, value: number) => line(id)!.onPressedMoveEnd({ overlay: { ...line(id), points: [{ timestamp: bars[0]!.timestamp, value }] } });
    act(() => dropAt('order-o1', 148.004));
    expect(on.onOrderDrag).toHaveBeenCalledWith('o1', 148);
    expect(on.onOrderMerge).not.toHaveBeenCalled();
    act(() => line('preview-stop')!.onPressedMoving({ overlay: { ...line('preview-stop'), points: [{ timestamp: 1, value: 146.5 }] } }));
    // The leg alone names the preview to the ticket.
    expect(on.onPreviewDrag).toHaveBeenCalledWith('stop', 146.5);
    act(() => dropAt('preview-stop', 146));
    expect(on.onPreviewDrag).toHaveBeenLastCalledWith('stop', 146);
    act(() => dropAt('alert-a1', 159));
    expect(on.onAlertMove).toHaveBeenCalledWith('a1', 159);
    // Dropped off the chart: nothing.
    act(() => dropAt('order-o1', -1));
    expect(on.onOrderDrag).toHaveBeenCalledTimes(1);
    // An order's line moving reports nothing until it is dropped.
    act(() => line('order-o1')!.onPressedMoving({ overlay: { ...line('order-o1'), points: [{ timestamp: 1, value: 150 }] } }));
    expect(on.onOrderDrag).toHaveBeenCalledTimes(1);
  });

  it('asks to merge a stop dropped within six pixels of another desk stop, put back at its own price, never onto a target or an order placed elsewhere', () => {
    const { chart, line, on } = mount({ account: account() });
    const dropAt = (id: string, value: number) => line(id)!.onPressedMoveEnd({ overlay: { ...line(id), points: [{ timestamp: bars[0]!.timestamp, value }] } });
    // o1 dropped at 149.03, where o2 lies: a merge, o1 drawn back at 149.
    act(() => dropAt('order-o1', 149.03));
    expect(on.onOrderMerge).toHaveBeenCalledWith('o1', 'o2');
    expect(on.onOrderDrag).not.toHaveBeenCalled();
    expect(chart.overlays.get('account:order-o1')!.points[0]!.value).toBe(149);
    // Seven pixels off: moved, not merged.
    act(() => dropAt('order-o1', 149.03 + 0.7));
    expect(on.onOrderDrag).toHaveBeenCalledWith('o1', 149.73);
    // On the TWS stop at 148: not the desk's, no merge.
    act(() => dropAt('order-o1', 148));
    expect(on.onOrderDrag).toHaveBeenLastCalledWith('o1', 148);
    // On the target: another kind.
    act(() => dropAt('order-o1', 160));
    expect(on.onOrderDrag).toHaveBeenLastCalledWith('o1', 160);
    expect(on.onOrderMerge).toHaveBeenCalledTimes(1);
  });

  it('acts on the line’s buttons: confirm or discard a draft, close the position, cancel an order, remove an alert', () => {
    const { line, on } = mount({ account: account(), alerts: [alert] });
    const click = (id: string, key?: string) => act(() => line(id)!.onClick({ overlay: line(id), figure: key ? { key } : undefined }));
    click('order-o1', 'confirm');
    expect(on.onOrderConfirm).toHaveBeenCalledWith('o1', 149);
    click('order-o1', 'discard');
    expect(on.onOrderDiscard).toHaveBeenCalledWith('o1');
    click('order-o1', 'cancel');
    expect(on.onOrderCancel).toHaveBeenCalledWith('o1');
    click('position', 'close');
    expect(on.onClosePosition).toHaveBeenCalledTimes(1);
    click('alert-a1', 'remove');
    expect(on.onAlertRemove).toHaveBeenCalledWith('a1');
    // A click on the line itself, or a remove on an order: nothing.
    click('order-o1');
    click('order-o1', 'remove');
    click('position', 'confirm');
    expect(on.onAlertRemove).toHaveBeenCalledTimes(1);
    expect(on.onOrderConfirm).toHaveBeenCalledTimes(1);
  });

  it('opens an order’s edit on a double click of a desk order alone, an alert’s on its line', () => {
    const preview = { leg: 'stop', kind: 'stop', price: 147, label: 'Stop' };
    const { line, on } = mount({ account: account(), alerts: [alert], previews: [preview] });
    const dblclick = (id: string) => act(() => line(id)!.onDoubleClick({ overlay: line(id) }));
    dblclick('order-o1');
    expect(on.onOrderEdit).toHaveBeenCalledWith('o1');
    dblclick('order-tws');
    dblclick('preview-stop');
    dblclick('position');
    expect(on.onOrderEdit).toHaveBeenCalledTimes(1);
    dblclick('alert-a1');
    expect(on.onAlertEdit).toHaveBeenCalledWith('a1');
  });
});
