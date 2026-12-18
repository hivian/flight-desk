import { useEffect, useEffectEvent, useRef } from 'react';
import { isEditable } from './use-delete-key.ts';

// The actions kept to undo; the oldest go past this.
const UNDO_DEPTH = 100;

// The chart's last actions, each with what puts it back, by stock: Cmd+Z (Ctrl+Z) undoes the last one on the stock on
// screen, a drawing, the plan or a line dragged. Left to a field being typed in, and to a modal dialog open: the order's
// window, not modal, leaves the chart live under it.
export function useUndo(symbol: string) {
  const stack = useRef<{ symbol: string; undo: () => void }[]>([]);
  const handle = useEffectEvent((event: KeyboardEvent) => {
    if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.key.toLowerCase() !== 'z') return;
    if (isEditable(event.target) || document.querySelector('dialog:modal')) return;
    const last = stack.current.findLastIndex((entry) => entry.symbol === symbol);
    if (last < 0) return;
    event.preventDefault();
    const [entry] = stack.current.splice(last, 1);
    entry!.undo();
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => handle(event);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);
  return (undo: () => void) => {
    stack.current.push({ symbol, undo });
    if (stack.current.length > UNDO_DEPTH) stack.current.shift();
  };
}
