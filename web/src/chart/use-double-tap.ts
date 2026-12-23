import { useEffect, useEffectEvent, type RefObject } from 'react';

const TAP_MS = 300;
const STILL_PX = 10;
const NEAR_PX = 30;

type Tap = { x: number; y: number; at: number };
const far = (a: Tap, b: Tap) => Math.hypot(a.x - b.x, a.y - b.y);

// Two quick taps at one place of `area`, given from its corner. The browser sends no dblclick there: klinecharts takes
// the touches. Listened for on its parent, where what the first tap brings up (the candle read) may take the second:
// nothing under it is pressed then.
export function useDoubleTap(area: RefObject<HTMLElement | null>, on: boolean, onDoubleTap: (x: number, y: number) => void) {
  const act = useEffectEvent(onDoubleTap);
  useEffect(() => {
    const touched = area.current;
    const root = touched?.parentElement;
    if (!on || !touched || !root) return;
    let down: Tap | null = null;
    let last: Tap | null = null;
    const tapOf = (event: TouchEvent): Tap => ({ x: event.changedTouches[0]!.clientX, y: event.changedTouches[0]!.clientY, at: event.timeStamp });
    const start = (event: TouchEvent) => {
      // A second finger is a pinch.
      down = event.touches.length === 1 ? tapOf(event) : null;
      if (!down) last = null;
    };
    const end = (event: TouchEvent) => {
      const tap = tapOf(event);
      const still = down !== null && tap.at - down.at < TAP_MS && far(tap, down) < STILL_PX;
      down = null;
      if (still && last && tap.at - last.at < TAP_MS && far(tap, last) < NEAR_PX) {
        last = null;
        event.preventDefault();
        const box = touched.getBoundingClientRect();
        return act(tap.x - box.left, tap.y - box.top);
      }
      last = still && touched.contains(event.target as Node) ? tap : null;
    };
    root.addEventListener('touchstart', start, { passive: true });
    root.addEventListener('touchend', end);
    return () => {
      root.removeEventListener('touchstart', start);
      root.removeEventListener('touchend', end);
    };
  }, [area, on]);
}
