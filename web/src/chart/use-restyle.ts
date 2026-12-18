import { useState } from 'react';

// A drawing's own settings while they are open (an Elliott wave's, a rectangle's): the drawing follows each change;
// cancelling puts back the look it had; validating keeps it on this drawing, and ⌘Z can undo it. Saved as the default,
// the look is the one every new drawing of that tool takes (`saveDefault`, with the drawing's tool).
export function useRestyle<L>(restyle: (id: string, look: L) => void, saveDefault: (look: L, tool: string) => void, undoable: (undo: () => void) => void) {
  const [editing, setEditing] = useState<{ id: string; tool: string; opened: L; look: L } | null>(null);
  return {
    open: (id: string, look: L, tool: string) => setEditing({ id, tool, opened: look, look }),
    look: editing?.look ?? null,
    tool: editing?.tool ?? null,
    onChange: (look: L) => {
      if (!editing) return;
      restyle(editing.id, look);
      setEditing({ ...editing, look });
    },
    onSaveDefault: () => {
      if (editing) saveDefault(editing.look, editing.tool);
    },
    onCancel: () => {
      if (editing) restyle(editing.id, editing.opened);
      setEditing(null);
    },
    onDone: () => {
      if (!editing) return;
      const { id, opened, look } = editing;
      if (JSON.stringify(opened) !== JSON.stringify(look)) undoable(() => restyle(id, opened));
      setEditing(null);
    },
  };
}
