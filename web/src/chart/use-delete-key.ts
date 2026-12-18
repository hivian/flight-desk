import { useEffect, useEffectEvent } from 'react';

const DELETE_KEYS = new Set(['Backspace', 'Delete']);

export const isEditable = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));

// Backspace or Delete on what is selected on the chart. No key lets it go: klinecharts keeps its own selection, which a
// click beside releases, and a selection the page alone forgot could not be made again by a click.
export function useDeleteKey(active: boolean, onDelete: () => void) {
  const handle = useEffectEvent((event: KeyboardEvent) => {
    if (!active || isEditable(event.target) || !DELETE_KEYS.has(event.key)) return;
    event.preventDefault();
    onDelete();
  });

  useEffect(() => {
    const listener = (event: KeyboardEvent) => handle(event);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);
}
