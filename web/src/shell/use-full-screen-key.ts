import { useEffect, useEffectEvent } from 'react';

// Escape brings the chart back from the whole screen, unless something else takes it: a modal dialog or a menu open, or
// a handler that marks it taken (a drawing let go, the chart's menu closed).
export function useFullScreenKey(full: boolean, leave: () => void) {
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== 'Escape' || document.querySelector('dialog:modal, :popover-open')) return;
    // Once every other handler has had it.
    setTimeout(() => event.defaultPrevented || leave());
  });
  useEffect(() => {
    if (!full) return;
    const listener = (event: KeyboardEvent) => onKey(event);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, [full]);
}
