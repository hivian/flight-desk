// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useUndo } from './use-undo.ts';

const press = (init: KeyboardEventInit, target: EventTarget = window) => target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));

describe('undo', () => {
  it("undoes the stock's own last action with Cmd+Z or Ctrl+Z, never another stock's, nor in a field being typed in", () => {
    const { result, rerender } = renderHook(({ symbol }) => useUndo(symbol), { initialProps: { symbol: 'AIR' } });
    const first = vi.fn();
    const second = vi.fn();
    result.current(first);
    result.current(second);
    rerender({ symbol: 'TTE' });
    const other = vi.fn();
    result.current(other);
    rerender({ symbol: 'AIR' });

    press({ key: 'z', metaKey: true });
    expect(second).toHaveBeenCalledTimes(1);
    press({ key: 'Z', ctrlKey: true });
    expect(first).toHaveBeenCalledTimes(1);
    press({ key: 'z', metaKey: true });
    expect(other).not.toHaveBeenCalled();

    const input = document.body.appendChild(document.createElement('input'));
    result.current(first);
    press({ key: 'z', metaKey: true }, input);
    press({ key: 'z', metaKey: true, shiftKey: true });
    press({ key: 'z' });
    expect(first).toHaveBeenCalledTimes(1);
  });

  it('keeps an undo refused for the next time, and one made on another stock for that stock', () => {
    const { result, rerender } = renderHook(({ symbol }) => useUndo(symbol), { initialProps: { symbol: 'AIR' } });
    const refusedOnce = vi.fn().mockReturnValueOnce(false);
    const elsewhere = vi.fn();
    result.current(refusedOnce);
    result.current(elsewhere, 'TTE');
    for (let i = 0; i < 3; i++) press({ key: 'z', metaKey: true });
    expect(refusedOnce).toHaveBeenCalledTimes(2);
    expect(elsewhere).not.toHaveBeenCalled();
    rerender({ symbol: 'TTE' });
    press({ key: 'z', metaKey: true });
    expect(elsewhere).toHaveBeenCalledTimes(1);
  });
});
