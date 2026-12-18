// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { tickRule } from '../../../shared/risk.ts';
import { usePlan } from './use-plan.ts';

const tickOf = tickRule({ minTick: 0.02, tickBands: [] } as never);
const STORAGE_KEY = 'flight-desk:plans';

describe('plan per stock', () => {
  beforeEach(() => localStorage.clear());

  it('poses a plan around the last price, flips it, keeps one per stock across a reload, and takes it off', () => {
    const { result, rerender } = renderHook(({ symbol }) => usePlan(symbol, null, false), { initialProps: { symbol: 'AIR' as string | null } });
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
    expect(renderHook(() => usePlan('AIR', null, false)).result.current.plan).toMatchObject({ side: 'SHORT' });
    rerender({ symbol: 'AIR' });
    act(() => result.current.edit(null));
    expect(result.current.plan).toBeNull();
    rerender({ symbol: null });
    expect(result.current.plan).toBeNull();
  });

  it('keeps the plan of an order of unknown fate on its stock, and changes nothing while an order is sent', () => {
    const pending = { symbol: 'AIR', plan: { side: 'LONG' as const, entry: 152, stop: 149, target: 160 } };
    const { result } = renderHook(() => usePlan('AIR', pending, true));
    expect(result.current.plan).toEqual(pending.plan);
    act(() => result.current.edit(null));
    expect(result.current.plan).toEqual(pending.plan);
  });

  it('starts with no plan when the ones kept are damaged', () => {
    localStorage.setItem(STORAGE_KEY, '{damaged');
    expect(renderHook(() => usePlan('AIR', null, false)).result.current.plan).toBeNull();
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ AIR: { side: 'UP' } }));
    expect(renderHook(() => usePlan('AIR', null, false)).result.current.plan).toBeNull();
  });
});
