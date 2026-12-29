// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { isEditable, useDeleteKey } from './use-delete-key.ts';

const press = (key: string, target: EventTarget = window) => target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));

describe('delete key', () => {
  it('deletes the selection with Backspace or Delete, only when something is selected, never in a field', () => {
    const onDelete = vi.fn();
    const { rerender } = renderHook(({ active }) => useDeleteKey(active, onDelete), { initialProps: { active: false } });
    press('Backspace');
    expect(onDelete).not.toHaveBeenCalled();
    rerender({ active: true });
    press('Backspace');
    press('Delete');
    press('x');
    expect(onDelete).toHaveBeenCalledTimes(2);
    const field = document.body.appendChild(document.createElement('textarea'));
    press('Backspace', field);
    expect(onDelete).toHaveBeenCalledTimes(2);
    // The settings of what is selected, open over it.
    const modal = vi.spyOn(document, 'querySelector').mockReturnValue(document.createElement('dialog'));
    press('Backspace');
    modal.mockRestore();
    expect(onDelete).toHaveBeenCalledTimes(2);
  });

  it('tells a field being typed in from the rest', () => {
    const editable = document.createElement('div');
    editable.contentEditable = 'true';
    document.body.append(editable);
    expect(isEditable(document.createElement('input'))).toBe(true);
    expect(isEditable(document.createElement('select'))).toBe(true);
    expect(isEditable(Object.assign(document.createElement('input'), { type: 'checkbox' }))).toBe(false);
    expect(isEditable(document.createElement('button'))).toBe(false);
    expect(isEditable(null)).toBe(false);
  });
});
