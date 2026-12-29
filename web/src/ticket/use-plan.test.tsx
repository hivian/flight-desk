// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { tickRule } from '../../../shared/risk.ts';
import { levelsBack, usePlan, type TradeTool } from './use-plan.ts';

const tickOf = tickRule({ minTick: 0.02, tickBands: [] } as never);
const STORAGE_KEY = 'flight-desk:trade-tools';
const reasons = { side: 'LONG' as const, thesis: 'The trend holds above its average.', invalidation: 'A close below 90.' };
// A tool as Hermes' plan poses it: a limit at its entry, his reasons with it.
const limit = (plan: TradeTool['plan']): TradeTool => ({ plan, orderType: 'LMT', riskPct: 1, reasons });
const kept = () => JSON.parse(localStorage.getItem(STORAGE_KEY)!) as Record<string, Record<string, unknown>>;
// The page loaded again: what the browser kept is all it has.
const reloaded = (symbol: string) => renderHook(() => usePlan(symbol, null, null)).result.current;

describe('plan per stock', () => {
  beforeEach(() => localStorage.clear());

  it('poses a plan around the last price, flips it, keeps one per stock across a reload, and takes it off', () => {
    const { result, rerender } = renderHook(({ symbol }) => usePlan(symbol, null, null), { initialProps: { symbol: 'AIR' as string | null } });
    expect(result.current.plan).toBeNull();
    act(() => result.current.create('LONG', 150, null, tickOf));
    const long = result.current.plan!;
    expect(long).toMatchObject({ side: 'LONG', entry: 150 });
    expect(long.stop).toBeLessThan(150);
    expect(long.target).toBeGreaterThan(150);
    act(() => void result.current.flip('SHORT', tickOf));
    expect(result.current.plan).toMatchObject({ side: 'SHORT' });
    expect(result.current.plan!.stop).toBeGreaterThan(result.current.plan!.entry);

    rerender({ symbol: 'TTE' });
    expect(result.current.plan).toBeNull();
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toHaveProperty('AIR');
    // A new page reads them back.
    expect(renderHook(() => usePlan('AIR', null, null)).result.current.plan).toMatchObject({ side: 'SHORT' });
    rerender({ symbol: 'AIR' });
    act(() => result.current.edit(null));
    expect(result.current.plan).toBeNull();
    rerender({ symbol: null });
    expect(result.current.plan).toBeNull();
  });

  it('keeps the plan of an order of unknown fate on its stock, and changes nothing while an order is sent', () => {
    const pending = { symbol: 'AIR', tool: limit({ side: 'LONG', entry: 152, stop: 149, target: 160 }) };
    const { result } = renderHook(() => usePlan('AIR', pending, 'AIR'));
    expect(result.current).toMatchObject(pending.tool);
    act(() => result.current.edit(null));
    act(() => result.current.set({ orderType: 'MKT' }));
    act(() => result.current.dropReasons('AIR'));
    expect(result.current).toMatchObject(pending.tool);
  });

  it('starts with no plan when the ones kept are damaged', () => {
    localStorage.setItem(STORAGE_KEY, '{damaged');
    expect(renderHook(() => usePlan('AIR', null, null)).result.current.plan).toBeNull();
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ AIR: { side: 'UP' } }));
    expect(renderHook(() => usePlan('AIR', null, null)).result.current.plan).toBeNull();
  });

  const levels = { side: 'LONG' as const, entry: 100, stop: 90, target: 130 };

  it('drops once the plans kept under the former key, never the one of an order of unknown fate', () => {
    localStorage.setItem('flight-desk:plans', JSON.stringify({ AIR: levels, TTE: levels }));
    const pending = { symbol: 'AIR', tool: limit({ ...levels, entry: 101, shares: 7 }) };
    const { result, rerender } = renderHook(({ symbol }) => usePlan(symbol, pending, 'AIR'), { initialProps: { symbol: 'AIR' } });
    expect(result.current.plan).toEqual(pending.tool.plan);
    rerender({ symbol: 'TTE' });
    expect(result.current.plan).toBeNull();
    expect(localStorage.getItem('flight-desk:plans')).toBeNull();
    // Known at last or not, a second reload finds it still.
    expect(reloaded('AIR')).toMatchObject(pending.tool);
  });

  it('takes a plan off a stock named, on screen or not, and puts it back; never under its own order being sent', () => {
    const { result, rerender } = renderHook(({ sending }) => usePlan('AIR', null, sending), { initialProps: { sending: null as string | null } });
    act(() => result.current.pose('TTE', limit(levels)));
    act(() => result.current.edit(levels));
    act(() => void result.current.restore('TTE', null));
    expect([result.current.of('TTE'), result.current.plan]).toEqual([null, levels]);
    expect(Object.keys(JSON.parse(localStorage.getItem(STORAGE_KEY)!))).toEqual(['AIR']);
    // Kept from before the order left, as the undo stack keeps it.
    const { restore } = result.current;
    rerender({ sending: 'AIR' });
    let done: boolean[] = [];
    act(() => void (done = [restore('AIR', null), restore('TTE', limit(levels))]));
    expect(done).toEqual([false, true]);
    expect([result.current.plan, result.current.of('TTE')]).toEqual([levels, limit(levels)]);
    rerender({ sending: null });
    act(() => void restore('AIR', null));
    expect(result.current.plan).toBeNull();
  });

  it('keeps a phone’s plans apart from the desk’s, for the page alone', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ AIR: levels }));
    const { result } = renderHook(() => usePlan('AIR', null, null, false));
    expect(result.current.plan).toBeNull();
    act(() => result.current.edit({ ...levels, entry: 120 }));
    expect(result.current.plan!.entry).toBe(120);
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toEqual({ AIR: levels });
  });

  it('does not bring back, on a change made here, a plan another tab took off', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ AIR: levels }));
    const here = renderHook(() => usePlan('TTE', null, null));
    const there = renderHook(() => usePlan('AIR', null, null));
    act(() => there.result.current.edit(null));
    act(() => here.result.current.edit(levels));
    expect(Object.keys(JSON.parse(localStorage.getItem(STORAGE_KEY)!))).toEqual(['TTE']);
  });

  it('brings the tool of each stock back whole after a reload: its order type, its risk or its shares, and Hermes’ reasons', () => {
    const { result, rerender } = renderHook(({ symbol }) => usePlan(symbol, null, null), { initialProps: { symbol: 'AIR' } });
    act(() => result.current.pose('AIR', limit(levels)));
    rerender({ symbol: 'TTE' });
    act(() => result.current.create('SHORT', 50, null, tickOf));
    act(() => result.current.set({ orderType: 'STP', riskPct: 0.25 }));
    act(() => result.current.edit((current) => current && { ...current, shares: 12 }));
    expect(reloaded('AIR')).toMatchObject(limit(levels));
    expect(reloaded('TTE')).toMatchObject({ plan: { side: 'SHORT', entry: 50, shares: 12 }, orderType: 'STP', riskPct: 0.25, reasons: null });
  });

  it('forgets all of a tool taken off: the next one goes at the market, on the default risk, without Hermes’ reasons', () => {
    const { result } = renderHook(() => usePlan('AIR', null, null));
    act(() => result.current.pose('AIR', limit(levels)));
    act(() => void result.current.restore('AIR', null));
    expect(kept()).toEqual({});
    act(() => result.current.create('LONG', 100, null, tickOf));
    expect(result.current).toMatchObject({ orderType: 'MKT', riskPct: 0.5, reasons: null });
    // Posed over one still there, as a phone does with the one it put out of sight.
    act(() => result.current.pose('AIR', limit({ ...levels, shares: 9 })));
    act(() => result.current.create('LONG', 100, null, tickOf));
    expect(result.current).toMatchObject({ orderType: 'MKT', riskPct: 0.5, reasons: null });
    expect(result.current.plan!.shares).toBeUndefined();
  });

  it('brings a tool kept without its order type back as a limit at its entry, never at the market', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ AIR: { ...levels, shares: 7 } }));
    expect(reloaded('AIR')).toMatchObject({ plan: { ...levels, shares: 7 }, orderType: 'LMT', riskPct: 0.5, reasons: null });
  });

  it('checks what the browser kept: a doubtful value falls back alone, and never costs another stock its tool', () => {
    const whole = { ...levels, orderType: 'STP', riskPct: 2, reasons };
    const read = (change: Record<string, unknown>) => {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ AIR: { ...whole, ...change }, TTE: whole }));
      expect(reloaded('TTE')).toMatchObject({ plan: levels, orderType: 'STP', riskPct: 2, reasons });
      return reloaded('AIR');
    };
    for (const orderType of ['STPLMT', 'market', null, 3]) expect(read({ orderType })).toMatchObject({ plan: levels, orderType: 'LMT', riskPct: 2, reasons });
    for (const riskPct of [-1, 101, 'all', null]) expect(read({ riskPct })).toMatchObject({ orderType: 'STP', riskPct: 0.5 });
    for (const shares of [-4, 1.5, '12', null]) expect(read({ shares }).plan!.shares).toBeUndefined();
    for (const doubtful of ['because', { ...reasons, side: 'UP' }, { ...reasons, thesis: ' ' }, { ...reasons, invalidation: 7 }]) expect(read({ reasons: doubtful })).toMatchObject({ plan: levels, orderType: 'STP', reasons: null });
    const long = read({ reasons: { ...reasons, thesis: 'a'.repeat(5000), invalidation: 'b'.repeat(5000) } }).reasons!;
    expect([long.thesis.length, long.invalidation.length]).toEqual([2000, 2000]);
    // Without its levels there is no tool to bring back.
    expect(read({ entry: 'high' }).plan).toBeNull();
    for (const damaged of ['null', '[]', '7', '"AIR"']) {
      localStorage.setItem(STORAGE_KEY, damaged);
      expect(reloaded('AIR').plan).toBeNull();
    }
  });

  it('opens without a tool, and works, in a browser that refuses its storage', () => {
    const refuse = () => {
      throw new DOMException('The operation is insecure.', 'SecurityError');
    };
    const spies = (['getItem', 'setItem', 'removeItem'] as const).map((method) => vi.spyOn(Storage.prototype, method).mockImplementation(refuse));
    try {
      const { result } = renderHook(() => usePlan('AIR', null, null));
      expect(result.current.plan).toBeNull();
      act(() => result.current.pose('AIR', limit(levels)));
      expect(result.current).toMatchObject(limit(levels));
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  it('writes the stock changed here alone, how its order goes with it, whatever another tab did to the others', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ AIR: levels, TTE: levels }));
    const here = renderHook(() => usePlan('TTE', null, null)).result;
    const there = renderHook(() => usePlan('AIR', null, null)).result;
    expect(kept()).toEqual({ AIR: levels, TTE: levels });
    act(() => there.current.set({ orderType: 'STP', riskPct: 0.25 }));
    act(() => here.current.set({ orderType: 'MKT' }));
    // Nothing to let go: nothing written over the other tab's.
    act(() => here.current.dropReasons('AIR'));
    act(() => here.current.dropReasons());
    expect(kept()).toMatchObject({ AIR: { orderType: 'STP', riskPct: 0.25 }, TTE: { orderType: 'MKT', riskPct: 0.5 } });
  });

  it('lets Hermes’ reasons argue for their side alone: gone from a plan turned, back once it is turned back', () => {
    const { result } = renderHook(() => usePlan('AIR', null, null));
    act(() => result.current.pose('AIR', limit(levels)));
    const before = result.current.of('AIR')!;
    act(() => void result.current.flip('SHORT', tickOf));
    expect(result.current).toMatchObject({ plan: { side: 'SHORT' }, orderType: 'LMT', riskPct: 1, reasons: null });
    act(() => void result.current.restore('AIR', before));
    expect(result.current).toMatchObject(limit(levels));
    act(() => result.current.dropReasons('AIR'));
    expect(result.current).toMatchObject({ plan: levels, orderType: 'LMT', riskPct: 1, reasons: null });
  });

  it('lets go of every reason of a phone at once, and keeps none of its tools', () => {
    const { result } = renderHook(() => usePlan('AIR', null, null, false));
    act(() => result.current.pose('AIR', limit(levels)));
    act(() => result.current.pose('TTE', limit(levels)));
    act(() => result.current.dropReasons());
    expect([result.current.of('AIR')!.reasons, result.current.of('TTE')!.reasons]).toEqual([null, null]);
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });
});

// 29 Dec. 2026: Cmd+Z on a move gave the levels back alone, the order left a limit, and took off the risk chosen since.
describe('a move undone', () => {
  const at = (entry: number, shares?: number) => ({ side: 'LONG' as const, entry, stop: 90, target: 130, shares });
  const market = (plan: TradeTool['plan']): TradeTool => ({ plan, orderType: 'MKT', riskPct: 0.5, reasons: null });

  it('puts back the market its entry was dragged off, one move at a time, never over a type chosen since', () => {
    const posed = market(at(100));
    const once: TradeTool = { ...posed, plan: at(105, 7), orderType: 'LMT', offMarket: true, frozen: true };
    const twice: TradeTool = { ...once, plan: at(110, 7) };
    const back = levelsBack(twice, once);
    expect(back).toEqual(once);
    expect(levelsBack(back, posed)).toMatchObject({ plan: at(100), orderType: 'MKT' });
    for (const orderType of ['MKT', 'LMT', 'STP'] as const) expect(levelsBack({ ...once, orderType, offMarket: false }, posed)).toMatchObject({ plan: at(100), orderType });
    // A limit before the move is one after it.
    expect(levelsBack({ ...once, offMarket: false }, { ...posed, orderType: 'LMT' }).orderType).toBe('LMT');
  });

  it('keeps the size chosen since, a risk or a number of shares, and lets go the shares the move froze', () => {
    // Moved, then nothing else: sized by the risk again.
    expect(levelsBack({ ...market(at(105, 12)), frozen: true }, market(at(100))).plan).toEqual(at(100));
    // Shares typed before stay the size, whatever moved.
    expect(levelsBack(market(at(105, 7)), market(at(100, 7))).plan).toEqual(at(100, 7));
    // A risk chosen since, and frozen by a price typed after it: never the shares of before.
    expect(levelsBack({ ...market(at(105)), riskPct: 1 }, market(at(100, 7)))).toMatchObject({ plan: at(100), riskPct: 1 });
    expect(levelsBack({ ...market(at(106, 24)), riskPct: 1, frozen: true }, market(at(100, 7)))).toMatchObject({ plan: at(100), riskPct: 1 });
    // Shares typed since.
    expect(levelsBack({ ...market(at(105, 9)), frozen: false }, market(at(100))).plan).toEqual(at(100, 9));
  });

  it('puts back the size set where the move was made, and the shares an earlier move froze there', () => {
    const typed = { ...market(at(100, 7)), frozen: false };
    expect(levelsBack(typed, market(at(100)), typed).plan).toEqual(at(100));
    const byRisk = { ...market(at(100)), riskPct: 1 };
    expect(levelsBack(byRisk, market(at(100, 7)), byRisk).plan).toEqual(at(100, 7));
    const frozen: TradeTool = { ...market(at(105, 12)), frozen: true };
    expect(levelsBack(levelsBack(typed, frozen, typed), market(at(100))).plan).toEqual(at(100));
    // Chosen once they closed: another risk, or other shares.
    expect(levelsBack({ ...byRisk, riskPct: 2 }, market(at(100, 7)), byRisk)).toMatchObject({ plan: at(100), riskPct: 2 });
    expect(levelsBack({ ...typed, plan: at(100, 9) }, market(at(100)), typed).plan).toEqual(at(100, 9));
  });

  it('brings back whole a tool taken off since', () => {
    expect(levelsBack(null, market(at(100, 7)))).toEqual(market(at(100, 7)));
  });

  it('takes a type set for one chosen, unless it is said to come from a move', () => {
    const { result } = renderHook(() => usePlan('AIR', null, null));
    act(() => result.current.create('LONG', 100, null, tickOf));
    act(() => result.current.set({ orderType: 'LMT', offMarket: true }));
    act(() => result.current.set({ riskPct: 1 }));
    expect(result.current.of('AIR')).toMatchObject({ orderType: 'LMT', offMarket: true });
    act(() => result.current.set({ orderType: 'STP' }));
    expect(result.current.of('AIR')).toMatchObject({ orderType: 'STP', offMarket: false });
  });
});
