import { TEXT_ALIGNS } from '../../../shared/schemas.ts';
import { Segmented } from '../ui.tsx';

const ALIGN_LABEL = { left: 'Left', center: 'Centre', right: 'Right' } as const;
type Align = (typeof TEXT_ALIGNS)[number];

// The text of a line or a rectangle in its settings: what it says, and where along it; `place` the other way to set it
// (above or below a line, top, middle or bottom in a box).
export function DrawingText<P extends string>({
  text,
  align,
  place,
  onText,
  onAlign,
}: {
  text: string;
  align: Align;
  place: { label: string; options: readonly { value: P; label: string }[]; value: P; onChange: (value: P) => void };
  onText: (text: string) => void;
  onAlign: (align: Align) => void;
}) {
  return (
    <div className="grid gap-2.5">
      <label className="grid gap-1 text-ink-2">
        Text
        <textarea value={text} onChange={(event) => onText(event.target.value)} rows={2} maxLength={500} placeholder="Nothing: no text" className="field resize-y px-2 py-1.5" />
      </label>
      <div className="flex items-center justify-between gap-3">
        <span className="text-ink-2">Position</span>
        <Segmented label="Text position" options={TEXT_ALIGNS.map((value) => ({ value, label: ALIGN_LABEL[value] }))} value={align} onChange={onAlign} size="sm" />
      </div>
      <div className="flex items-center justify-between gap-3">
        <span className="text-ink-2">{place.label}</span>
        <Segmented label={place.label} options={place.options} value={place.value} onChange={place.onChange} size="sm" />
      </div>
    </div>
  );
}
