import { describe, expect, it } from 'vitest';
import { openDatabase } from '../db/database.ts';
import { createDrawingStore } from '../drawings/drawing-store.ts';
import { registerChartTools, type ChartDesk } from './chart-tools.ts';
import { fakeServer } from './fake-mcp-server.ts';

const NOW = Date.UTC(2026, 10, 2, 15);

// What Hermes draws unasked, against the desk's own store.
describe('draw_on_chart, to illustrate what he says', () => {
  const level = (price: number) => ({ tool: 'horizontalRayLine', points: [{ time: '2026-11-02', price }] });
  const illustrated = (drawsAtOnce = true, told = (_: string): void => undefined) => {
    const drawings = createDrawingStore(openDatabase(':memory:'));
    const { server, call } = fakeServer();
    registerChartTools(server, { drawings, onDrawings: () => undefined, drawsAtOnce: () => drawsAtOnce, told, now: () => NOW } as unknown as ChartDesk);
    return { drawings, call, levels: () => drawings.forSymbol('AIR').map((drawing) => drawing.points[0]!.value).sort() };
  };

  it("takes the place of what he last drew that way, and leaves what the trader asked for", async () => {
    const { drawings, call, levels } = illustrated();
    await call('draw_on_chart', { symbol: 'AIR', drawings: [level(140)] });
    await call('draw_on_chart', { symbol: 'AIR', drawings: [level(150), level(155)], illustrates: true });
    expect(drawings.spokenOn('AIR')).toHaveLength(2);
    await call('draw_on_chart', { symbol: 'AIR', drawings: [level(160)], illustrates: true });
    expect(levels()).toEqual([140, 160]);
  });

  it('waits for the trader to show them when he chose so, says so, and marks them for the page; what he asks for lands', async () => {
    const told: string[] = [];
    const { drawings, call, levels } = illustrated(false, (text) => told.push(text));
    expect((await call('draw_on_chart', { symbol: 'AIR', drawings: [level(150)], illustrates: true })).note).toContain('Show on the chart');
    expect(told).toEqual([]);
    expect(drawings.forSymbol('AIR')[0]!.waiting).toBe(true);
    expect((await call('draw_on_chart', { symbol: 'AIR', drawings: [level(140)] })).note).toBeUndefined();
    expect(told).toEqual(['A drawing on AIR.']);
    expect(drawings.forSymbol('AIR').map((drawing) => drawing.waiting)).toEqual([true, undefined]);
    // Shown, it stays so, and still gives its place to his next ones.
    drawings.showWaiting('AIR');
    expect(drawings.forSymbol('AIR').map((drawing) => drawing.waiting)).toEqual([undefined, undefined]);
    await call('draw_on_chart', { symbol: 'AIR', drawings: [level(160)], illustrates: true });
    expect(levels()).toEqual([140, 160]);
    expect(drawings.forSymbol('AIR').at(-1)!.waiting).toBe(true);
  });

  it("leaves the trader the one he moved: it is his from then on", async () => {
    const { drawings, call, levels } = illustrated();
    await call('draw_on_chart', { symbol: 'AIR', drawings: [level(150)], illustrates: true });
    const [spoken] = drawings.forSymbol('AIR');
    drawings.save({ ...spoken!, points: [{ ...spoken!.points[0]!, value: 151 }] }, NOW);
    await call('draw_on_chart', { symbol: 'AIR', drawings: [level(160)], illustrates: true });
    expect(levels()).toEqual([151, 160]);
  });

  it('keeps the last ones when the new ones are refused, and refuses more than four', async () => {
    const { call, levels } = illustrated();
    await call('draw_on_chart', { symbol: 'AIR', drawings: [level(150)], illustrates: true });
    expect((await call('draw_on_chart', { symbol: 'AIR', drawings: [1, 2, 3, 4, 5].map(level), illustrates: true })).error).toContain('4');
    expect((await call('draw_on_chart', { symbol: 'AIR', drawings: [{ tool: 'segment', points: [{ time: '2026-11-02', price: 1 }] }], illustrates: true })).error).toContain('Drawing 1');
    expect(levels()).toEqual([150]);
  });
});
