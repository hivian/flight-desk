// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { tickRule } from '../../../shared/risk.ts';
import { useSimpleOrder } from './use-simple-order.ts';

const tickOf = tickRule({ minTick: 0.02, tickBands: [] } as never);
const input = (patch: Partial<Parameters<typeof useSimpleOrder>[0]> = {}) => ({ symbol: 'AIR', lastPrice: 152.01, tickOf, held: 0, previewing: true, ...patch });

describe('order alone', () => {
  it('opens at a stop on the last price, exits at the market against a position, and keeps a price and legs per stock', () => {
    const { result, rerender } = renderHook((props) => useSimpleOrder(props), { initialProps: input() });
    expect(result.current).toMatchObject({ side: 'LONG', orderType: 'STP', price: 152, legs: { stop: null, target: null } });
    expect(result.current.previews.map((p) => p.leg ?? p.kind)).toHaveLength(1);

    act(() => result.current.setPrice(151.5));
    act(() => result.current.setLeg('stop', 149));
    act(() => result.current.setLeg('target', 160));
    expect(result.current.price).toBe(151.5);
    expect(result.current.previews).toHaveLength(3);

    rerender(input({ symbol: 'TTE', lastPrice: 58.03 }));
    expect(result.current.price).toBe(58.04);
    expect(result.current.legs).toEqual({ stop: null, target: null });

    // Selling 30 shares held: an exit, at the market, without legs drawn.
    rerender(input({ held: 30 }));
    act(() => result.current.setSide('SHORT'));
    expect(result.current.orderType).toBe('MKT');
    expect(result.current.previews).toEqual([]);
    act(() => result.current.setOrderType('LMT'));
    expect(result.current.orderType).toBe('LMT');
    rerender(input({ held: 30, previewing: false }));
    expect(result.current.previews).toEqual([]);
  });
});
