import { useEffect, useState, type RefObject } from 'react';

// How near its end a scroll counts as there: a finger rarely stops on the last pixel.
const END_PX = 8;

// Whether the window around `inside` was seen to its end since it opened, scrolled there or tall enough to hold it all.
// Off, or out of such a window, there is nothing to read.
export function useReadThrough(inside: RefObject<HTMLElement | null>, on: boolean): boolean {
  const [read, setRead] = useState(!on);
  useEffect(() => {
    const pane = inside.current?.closest<HTMLElement>('[data-read-through]');
    if (!on || !pane) return setRead(true);
    // Opened, or holding another order: read from its top. Closed, a window kept mounted has no height.
    let fresh = true;
    const look = () => {
      if (pane.clientHeight === 0) {
        fresh = true;
        return setRead(false);
      }
      if (fresh) pane.scrollTop = 0;
      fresh = false;
      if (pane.scrollHeight - pane.clientHeight - pane.scrollTop <= END_PX) setRead(true);
    };
    look();
    // The window's own size, and what it holds growing as an option unfolds.
    const observer = new ResizeObserver(look);
    for (const each of [pane, ...pane.children]) observer.observe(each);
    pane.addEventListener('scroll', look, { passive: true });
    return () => {
      observer.disconnect();
      pane.removeEventListener('scroll', look);
    };
  }, [inside, on]);
  return read;
}
