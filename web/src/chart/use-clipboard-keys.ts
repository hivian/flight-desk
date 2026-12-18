import { useEffect, useEffectEvent } from 'react';
import { isEditable } from './use-delete-key.ts';

// ⌘C and ⌘V on the chart (Ctrl elsewhere): each handler says whether it took the key. One it left (nothing selected,
// nothing copied) does what the page does; a field being typed in, or a dialog open, keeps the keys for itself.
export function useClipboardKeys(onCopy: () => boolean, onPaste: () => boolean) {
  const handle = useEffectEvent((event: KeyboardEvent) => {
    if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || isEditable(event.target) || document.querySelector('dialog:modal')) return;
    const key = event.key.toLowerCase();
    if ((key === 'c' && onCopy()) || (key === 'v' && onPaste())) event.preventDefault();
  });

  useEffect(() => {
    const listener = (event: KeyboardEvent) => handle(event);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);
}
