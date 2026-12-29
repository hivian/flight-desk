// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { tickRule } from '../../../shared/risk.ts';
import { usePlan } from './use-plan.ts';

const tickOf = tickRule({ minTick: 0.02, tickBands: [] } as never);
const STORAGE_KEY = 'flight-desk:trade-tools';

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
    const pending = { symbol: 'AIR', plan: { side: 'LONG' as const, entry: 152, stop: 149, target: 160 } };
    const { result } = renderHook(() => usePlan('AIR', pending, 'AIR'));
    expect(result.current.plan).toEqual(pending.plan);
    act(() => result.current.edit(null));
    expect(result.current.plan).toEqual(pending.plan);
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
    const pending = { symbol: 'AIR', plan: { ...levels, entry: 101, shares: 7 } };
    const { result, rerender } = renderHook(({ symbol }) => usePlan(symbol, pending, 'AIR'), { initialProps: { symbol: 'AIR' } });
    expect(result.current.plan).toEqual(pending.plan);
    rerender({ symbol: 'TTE' });
    expect(result.current.plan).toBeNull();
    expect(localStorage.getItem('flight-desk:plans')).toBeNull();
    // Known at last or not, a second reload finds it still.
    expect(renderHook(() => usePlan('AIR', null, null)).result.current.plan).toEqual(pending.plan);
  });

  it('takes a plan off a stock named, on screen or not, and puts it back; never under its own order being sent', () => {
    const { result, rerender } = renderHook(({ sending }) => usePlan('AIR', null, sending), { initialProps: { sending: null as string | null } });
    act(() => result.current.editFor('TTE', levels));
    act(() => result.current.edit(levels));
    act(() => void result.current.restore('TTE', null));
    expect([result.current.of('TTE'), result.current.plan]).toEqual([null, levels]);
    expect(Object.keys(JSON.parse(localStorage.getItem(STORAGE_KEY)!))).toEqual(['AIR']);
    // Kept from before the order left, as the undo stack keeps it.
    const { restore } = result.current;
    rerender({ sending: 'AIR' });
    let done: boolean[] = [];
    act(() => void (done = [restore('AIR', null), restore('TTE', levels)]));
    expect(done).toEqual([false, true]);
    expect([result.current.plan, result.current.of('TTE')]).toEqual([levels, levels]);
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
});
