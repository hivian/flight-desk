import { describe, expect, it, vi } from 'vitest';
import type { Drawing, Instrument, PriceAlert } from '../../../shared/schemas.ts';
import { registerChartTools, type ChartDesk } from './chart-tools.ts';
import { fakeServer } from './fake-mcp-server.ts';

// 2 Nov 2026, 15:00 UTC: 16:00 in Paris.
const NOW = Date.UTC(2026, 10, 2, 15);
const ID = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const airbus = { symbol: 'AIR', name: 'Airbus', currency: 'EUR', exchange: 'SBF' } as Instrument;

// A desk of arrays and spies: the drawings and the alerts as they are saved, the pages' notifications as they are sent.
function desk(patch: Partial<ChartDesk> = {}) {
  const drawings: Drawing[] = [];
  const alerts: PriceAlert[] = [];
  const onDrawings = vi.fn();
  const onPriceAlerts = vi.fn();
  const built: ChartDesk = {
    drawings: {
      save: (drawing: Drawing) => void drawings.push(drawing),
      forSymbol: (symbol: string) => drawings.filter((drawing) => drawing.symbol === symbol),
      remove: (id: string) => {
        const i = drawings.findIndex((drawing) => drawing.id === id);
        if (i >= 0) drawings.splice(i, 1);
      },
    } as unknown as ChartDesk['drawings'],
    priceAlerts: {
      waiting: () => alerts.filter((alert) => alert.triggeredAt === null),
      add: (stock: { symbol: string; currency: PriceAlert['currency'] }, price: number, lastPrice: number, at: number, closeUnit: PriceAlert['closeUnit']) => {
        const alert: PriceAlert = { id: ID, symbol: stock.symbol, currency: stock.currency, price, direction: price >= lastPrice ? 'above' : 'below', note: null, repeat: false, closeUnit, createdAt: at, triggeredAt: null, triggeredPrice: null };
        alerts.push(alert);
        return alert;
      },
      change: vi.fn((id: string, _price: number, _last: number, _at: number, { note }: { note?: string | null }) => {
        const alert = alerts.find((each) => each.id === id);
        if (alert && note !== undefined) alert.note = note;
        return alert !== undefined;
      }),
      remove: (id: string) => {
        const i = alerts.findIndex((alert) => alert.id === id);
        if (i < 0) return false;
        alerts.splice(i, 1);
        return true;
      },
    } as unknown as ChartDesk['priceAlerts'],
    instruments: () => [airbus],
    lastPrice: async () => 150,
    onDrawings,
    onPriceAlerts,
    drawsAtOnce: () => true,
    now: () => NOW,
    ...patch,
  };
  const { server, call, rejects } = fakeServer();
  registerChartTools(server, built);
  return { call, rejects, drawings, alerts, onDrawings, onPriceAlerts };
}

describe('draw_on_chart', () => {
  it('saves the drawings on the stock, each with its points as Paris moments, and tells the pages', async () => {
    const { call, drawings, onDrawings } = desk();
    const result = await call('draw_on_chart', {
      symbol: 'AIR',
      drawings: [
        { tool: 'horizontalStraightLine', points: [{ time: '2026-11-02', price: 148 }] },
        { tool: 'segment', points: [{ time: '2026-10-01', price: 140 }, { time: '2026-11-02 16:00', price: 152 }], text: 'trend' },
      ],
    });
    expect(result.drawn).toHaveLength(2);
    expect(drawings.map((drawing) => drawing.tool)).toEqual(['horizontalStraightLine', 'segment']);
    expect(drawings[1]!.points[1]).toEqual({ timestamp: NOW, value: 152 });
    expect(drawings[1]!.text).toBe('trend');
    expect(onDrawings).toHaveBeenCalledWith('AIR');
  });

  it("refuses a drawing without its tool's number of points, and saves none of the lot", async () => {
    const { call, drawings, onDrawings } = desk();
    const result = await call('draw_on_chart', {
      symbol: 'AIR',
      drawings: [
        { tool: 'horizontalStraightLine', points: [{ time: '2026-11-02', price: 148 }] },
        { tool: 'segment', points: [{ time: '2026-10-01', price: 140 }] },
      ],
    });
    expect(result.error).toContain('Drawing 2');
    expect(drawings).toHaveLength(0);
    expect(onDrawings).not.toHaveBeenCalled();
  });

  it('refuses a date in another shape than a Paris day or moment', async () => {
    const { call } = desk();
    const result = await call('draw_on_chart', { symbol: 'AIR', drawings: [{ tool: 'priceLine', points: [{ time: '02/11/2026', price: 148 }] }] });
    expect(result.error).toContain('YYYY-MM-DD');
  });

  it('takes a dozen drawings at most, on a ticker', () => {
    const { rejects } = desk();
    rejects('draw_on_chart', { symbol: 'AIR', drawings: [] });
    rejects('draw_on_chart', { symbol: '', drawings: [{ tool: 'priceLine', points: [{ time: '2026-11-02', price: 148 }] }] });
    rejects('draw_on_chart', { symbol: 'AIR', drawings: Array.from({ length: 13 }, () => ({ tool: 'priceLine', points: [{ time: '2026-11-02', price: 148 }] })) });
  });
});

describe('erase_drawings', () => {
  it("takes off the stock's drawings among the ids given, counts the unknown ones, and tells the pages only when one went", async () => {
    const { call, drawings, onDrawings } = desk();
    await call('draw_on_chart', { symbol: 'AIR', drawings: [{ tool: 'priceLine', points: [{ time: '2026-11-02', price: 148 }] }] });
    const [drawn] = drawings;
    onDrawings.mockClear();
    expect(await call('erase_drawings', { symbol: 'AIR', ids: [drawn!.id, OTHER] })).toEqual({ erased: 1, unknown: 1 });
    expect(drawings).toHaveLength(0);
    expect(onDrawings).toHaveBeenCalledTimes(1);
    expect(await call('erase_drawings', { symbol: 'AIR', ids: [OTHER] })).toEqual({ erased: 0, unknown: 1 });
    expect(onDrawings).toHaveBeenCalledTimes(1);
  });

  it("leaves another stock's drawing alone", async () => {
    const { call, drawings } = desk();
    await call('draw_on_chart', { symbol: 'AIR', drawings: [{ tool: 'priceLine', points: [{ time: '2026-11-02', price: 148 }] }] });
    expect(await call('erase_drawings', { symbol: 'MC', ids: [drawings[0]!.id] })).toEqual({ erased: 0, unknown: 1 });
    expect(drawings).toHaveLength(1);
  });
});

describe('set_price_alert', () => {
  it('poses the alert on a followed stock, its side from the last price, with its note, and tells the pages', async () => {
    const { call, alerts, onPriceAlerts } = desk();
    const result = await call('set_price_alert', { symbol: 'AIR', price: 155, note: 'October top' });
    expect(result).toMatchObject({ id: ID, symbol: 'AIR', currency: 'EUR', price: 155, direction: 'above', note: 'October top', lastPrice: 150 });
    expect(alerts[0]!.note).toBe('October top');
    expect(onPriceAlerts).toHaveBeenCalledWith('AIR');
    const below = await call('set_price_alert', { symbol: 'AIR', price: 140 });
    expect(below).toMatchObject({ direction: 'below', note: null, closeUnit: null });
  });

  it('poses an alert on a bar\'s close of the unit asked, and says so to the page talking', async () => {
    const told = vi.fn();
    const { call, alerts } = desk({ told });
    expect(await call('set_price_alert', { symbol: 'AIR', price: 155, closeUnit: '1h' })).toMatchObject({ price: 155, direction: 'above', closeUnit: '1h' });
    expect(alerts[0]!.closeUnit).toBe('1h');
    expect(told).toHaveBeenCalledWith('Alert on the 1 h close set on AIR at 155.');
  });

  it('refuses a stock the desk does not follow, and one without a known price', async () => {
    const { call, alerts } = desk();
    expect((await call('set_price_alert', { symbol: 'MC', price: 600 })).error).toContain('watchlist');
    const { call: without } = desk({ lastPrice: async () => null });
    expect((await without('set_price_alert', { symbol: 'AIR', price: 155 })).error).toContain('No known price');
    expect(alerts).toHaveLength(0);
  });

  it('wants a positive price and a short note', () => {
    const { rejects } = desk();
    rejects('set_price_alert', { symbol: 'AIR', price: 0 });
    rejects('set_price_alert', { symbol: 'AIR', price: 155, note: 'x'.repeat(201) });
    // Weeks have no close an alert waits for.
    rejects('set_price_alert', { symbol: 'AIR', price: 155, closeUnit: '1W' });
  });
});

describe('list_price_alerts and remove_price_alert', () => {
  it('lists what waits, takes one off by id, and refuses an unknown one', async () => {
    const { call, alerts, onPriceAlerts } = desk();
    await call('set_price_alert', { symbol: 'AIR', price: 155 });
    expect(await call('list_price_alerts')).toMatchObject([{ id: ID, symbol: 'AIR', price: 155 }]);
    onPriceAlerts.mockClear();
    expect(await call('remove_price_alert', { id: ID })).toEqual({ removed: ID, symbol: 'AIR', price: 155 });
    expect(alerts).toHaveLength(0);
    expect(onPriceAlerts).toHaveBeenCalledWith('AIR');
    expect((await call('remove_price_alert', { id: OTHER })).error).toContain('not found');
  });
});
