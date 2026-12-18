import { DRAWING_EXTENDS } from '../../../shared/schemas.ts';
import { Dialog, Segmented } from '../ui.tsx';
import { EXTEND_LABEL } from './fib.ts';
import type { RectLook } from './rect.ts';
import { DrawingText } from './DrawingText.tsx';
import { SettingsFooter } from './SaveAsDefault.tsx';
import { t } from '../../../shared/i18n.ts';

type Props = { look: RectLook | null; tool: string | null; onChange: (look: RectLook) => void; onSaveDefault: () => void; onCancel: () => void; onDone: () => void };

// TradingView's rectangle settings, for the rectangle double-clicked: prolonged to the left, the right, or both, a zone
// read on across the chart, and a text in it. The rectangle follows each change; cancelling puts it back.
export function RectSettings({ look, tool, onChange, onSaveDefault, onCancel, onDone }: Props) {
  return (
    <Dialog open={look !== null} label={t('Rectangle')} onClose={onCancel} movable className="mt-[8vh] w-[min(420px,calc(100vw-32px))]">
      {look && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            onDone();
          }}
          className="grid gap-4 p-4"
        >
          <h2 className="font-bold text-ink">{t('Rectangle')}</h2>
          <div className="flex items-center justify-between gap-3">
            <span className="text-ink-2">{t('Prolonger')}</span>
            <Segmented
              label={t('Prolonger le rectangle')}
              options={DRAWING_EXTENDS.map((value) => ({ value, label: EXTEND_LABEL[value] }))}
              value={look.extend}
              onChange={(extend) => onChange({ ...look, extend })}
              size="sm"
            />
          </div>
          <DrawingText
            text={look.text}
            align={look.textAlign}
            onText={(text) => onChange({ ...look, text })}
            onAlign={(textAlign) => onChange({ ...look, textAlign })}
            place={{
              label: t('Hauteur'),
              options: [
                { value: 'top', label: t('En haut') },
                { value: 'middle', label: t('Au milieu') },
                { value: 'bottom', label: t('En bas') },
              ],
              value: look.textBaseline,
              onChange: (textBaseline) => onChange({ ...look, textBaseline }),
            }}
          />
          <SettingsFooter look={look} tool={tool} onSaveDefault={onSaveDefault} onCancel={onCancel} />
        </form>
      )}
    </Dialog>
  );
}
