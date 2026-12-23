// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useRestyle } from './use-restyle.ts';

describe('a drawing’s settings', () => {
  it('restyles the drawing live, keeps the look on it when validated, and makes it its tool’s default only when asked', () => {
    const restyle = vi.fn();
    const saveDefault = vi.fn();
    const undoable = vi.fn();
    const { result } = renderHook(() => useRestyle<{ extend: string }>(restyle, saveDefault, undoable));
    act(() => result.current.open('d1', { extend: 'none' }, 'rect'));
    expect(result.current.tool).toBe('rect');
    act(() => result.current.onChange({ extend: 'right' }));
    expect(restyle).toHaveBeenLastCalledWith('d1', { extend: 'right' });
    // Validated: the drawing keeps it, undoable; no default changed.
    act(() => result.current.onDone());
    expect(saveDefault).not.toHaveBeenCalled();
    expect(undoable).toHaveBeenCalledTimes(1);
    // Saved as the default: the look on screen, for the drawing's tool.
    act(() => result.current.open('d2', { extend: 'left' }, 'horizontalRayLine'));
    act(() => result.current.onSaveDefault());
    expect(saveDefault).toHaveBeenCalledWith({ extend: 'left' }, 'horizontalRayLine');
    // Cancelled: the drawing back as it was.
    act(() => result.current.onChange({ extend: 'both' }));
    act(() => result.current.onCancel());
    expect(restyle).toHaveBeenLastCalledWith('d2', { extend: 'left' });
    expect(result.current.look).toBeNull();
  });
});

describe('the save as default button', () => {
  it('sits in a line’s settings, saves on a click and says for which tool, and comes back once the look changes', async () => {
    const { cleanup, fireEvent, render, screen } = await import('@testing-library/react');
    const { LineSettings } = await import('./LineSettings.tsx');
    const onSaveDefault = vi.fn();
    const look = { text: '', textAlign: 'right', textPosition: 'above' } as const;
    const props = { tool: 'horizontalRayLine', onChange: vi.fn(), onSaveDefault, onCancel: vi.fn(), onDone: vi.fn() };
    const { rerender } = render(<LineSettings look={look} {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer par défaut' }));
    expect(onSaveDefault).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('status').textContent).toBe('Style enregistré pour les prochains tracés « Demi-droite horizontale ».');
    rerender(<LineSettings look={{ ...look, textPosition: 'below' }} {...props} />);
    expect(screen.getByRole('button', { name: 'Enregistrer par défaut' })).toBeTruthy();
    cleanup();
  });
});
