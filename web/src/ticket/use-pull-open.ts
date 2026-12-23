import { useEffect, useRef, useState, type TouchEvent } from 'react';

// How far a finger goes, more up or down than across, before the window follows it.
const PULL_PX = 12;

// A phone's order window pulled open: a finger up on it makes it as tall as what it holds, over the chart up to the bar
// at the top; what is left scrolls then. A finger down from its top gives the chart back. `scroller`: what scrolls in it.
export function usePullOpen(open: boolean, scroller: string) {
  // What the window hides below, and where the page starts under the top bar.
  const [pulled, setPulled] = useState<{ hidden: number; top: number } | null>(null);
  useEffect(() => setPulled(null), [open]);
  const from = useRef<{ x: number; y: number } | null>(null);
  return {
    pulled,
    onTouchStart: ({ touches, target, currentTarget }: TouchEvent) => {
      const touch = touches[0];
      // Not from the slide that sends, nor from a window opened over this one.
      const elsewhere = (target as Element).closest('[role="slider"]') || (target as Element).closest('dialog') !== currentTarget.closest('dialog');
      from.current = touch && !elsewhere ? { x: touch.clientX, y: touch.clientY } : null;
    },
    onTouchMove: ({ touches, currentTarget }: TouchEvent) => {
      const [start, touch, pane] = [from.current, touches[0], currentTarget.querySelector(scroller)];
      if (!start || !touch || !pane) return;
      const down = touch.clientY - start.y;
      if (Math.abs(down) < PULL_PX || Math.abs(down) < Math.abs(touch.clientX - start.x)) return;
      from.current = null;
      if (down < 0 && !pulled && pane.scrollHeight > pane.clientHeight) setPulled({ hidden: pane.scrollHeight - pane.clientHeight, top: document.querySelector('main')?.getBoundingClientRect().top ?? 0 });
      if (down > 0 && pulled && pane.scrollTop <= 0) setPulled(null);
    },
  };
}
