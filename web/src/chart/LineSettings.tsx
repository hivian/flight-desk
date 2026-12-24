import { Dialog } from '../ui.tsx';
import { DrawingText } from './DrawingText.tsx';
import type { LineLook } from './rect.ts';
import { SettingsFooter } from './SaveAsDefault.tsx';

type Props = { look: LineLook | null; tool: string | null; onChange: (look: LineLook) => void; onSaveDefault: () => void; onCancel: () => void; onDone: () => void };

// A line's settings, for the line double-clicked: its text, at its start, middle or end, above or below it, as
// TradingView writes one. The line follows each change; cancelling puts it back.
export function LineSettings({ look, tool, onChange, onSaveDefault, onCancel, onDone }: Props) {
  return (
    <Dialog open={look !== null} label="Line" onClose={onCancel} movable className="mt-[8vh] w-[min(420px,calc(100vw-32px))]">
      {look && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            onDone();
          }}
          className="grid gap-4 p-4"
        >
          <h2 className="font-bold text-ink">Line</h2>
          <DrawingText
            text={look.text}
            align={look.textAlign}
            onText={(text) => onChange({ ...look, text })}
            onAlign={(textAlign) => onChange({ ...look, textAlign })}
            place={{
              label: 'Side',
              options: [
                { value: 'above', label: 'Above' },
                { value: 'below', label: 'Below' },
              ],
              value: look.textPosition,
              onChange: (textPosition) => onChange({ ...look, textPosition }),
            }}
          />
          <SettingsFooter look={look} tool={tool} onSaveDefault={onSaveDefault} onCancel={onCancel} />
        </form>
      )}
    </Dialog>
  );
}
