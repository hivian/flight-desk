import { ELLIOTT_DEGREES } from '../../../shared/schemas.ts';
import { ColorPicker } from './ColorPicker.tsx';
import { Dialog, Segmented } from '../ui.tsx';
import { DEFAULT_ELLIOTT, DEGREE_NAME, ELLIOTT_WIDTHS, elliottLabel, type ElliottDegree, type ElliottLook } from './elliott.ts';
import { templatesOf, withoutTemplate, withTemplate, type ToolTemplate } from './tool-templates.ts';
import { ToolTemplateMenu } from './ToolTemplateMenu.tsx';
import { SaveAsDefault } from './SaveAsDefault.tsx';
import { t } from '../../../shared/i18n.ts';

type Props = {
  look: ElliottLook | null;
  onChange: (look: ElliottLook) => void;
  templates: readonly ToolTemplate[];
  onTemplates: (templates: ToolTemplate[]) => void;
  tool: string | null;
  onSaveDefault: () => void;
  onCancel: () => void;
  onDone: () => void;
};

const sample = (degree: ElliottDegree) => `${elliottLabel(degree, '1')} ${elliottLabel(degree, '2')} … ${elliottLabel(degree, 'A')}`;

// TradingView's settings of an Elliott wave, for the wave double-clicked: its degree, which names its turns, its colour,
// its line's width, its path shown. The wave follows each change; cancelling puts back the look it had.
export function ElliottSettings({ look, onChange, tool, onSaveDefault, templates, onTemplates, onCancel, onDone }: Props) {
  return (
    <Dialog open={look !== null} label={t('Vague d’Elliott')} onClose={onCancel} movable className="mt-[8vh] w-[min(380px,calc(100vw-32px))]">
      {look && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            onDone();
          }}
          className="grid gap-4 p-4"
        >
          <h2 className="font-bold text-ink">{t('Vague d’Elliott')}</h2>
          <div className="grid gap-2.5">
            <label className="flex items-center justify-between gap-3 text-ink-2">
              {t('Degré')}
              <select value={look.degree} onChange={(event) => onChange({ ...look, degree: event.target.value as ElliottDegree })} className="field py-1">
                {ELLIOTT_DEGREES.map((degree) => (
                  <option key={degree} value={degree}>
                    {`${t('{label} :', { label: DEGREE_NAME[degree] })} ${sample(degree)}`}
                  </option>
                ))}
              </select>
            </label>
            <div className="flex items-center justify-between gap-3">
              <span className="text-ink-2">{t('Couleur')}</span>
              <ColorPicker label={t('Couleur de la vague')} value={look.color} onChange={(color) => onChange({ ...look, color })} />
            </div>
            <div className="flex items-center justify-between gap-3">
              <span className="text-ink-2">{t('Épaisseur de la ligne')}</span>
              <Segmented
                label={t('Épaisseur de la ligne')}
                options={ELLIOTT_WIDTHS.map((value) => ({ value, label: String(value) }))}
                value={look.width}
                onChange={(width) => onChange({ ...look, width })}
                size="sm"
              />
            </div>
            <label className="flex items-center gap-2 text-ink-2">
              <input type="checkbox" checked={look.line} onChange={(event) => onChange({ ...look, line: event.target.checked })} className="accent-[var(--color-set)]" />
              {t('Tracer la ligne entre les sommets')}
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-2 border-t border-rule pt-3">
            <ToolTemplateMenu
              templates={templatesOf(templates, 'elliott')}
              onApply={onChange}
              onDefault={() => onChange(DEFAULT_ELLIOTT)}
              onSave={(name) => onTemplates(withTemplate(templates, { tool: 'elliott', name, style: look }))}
              onRemove={(name) => onTemplates(withoutTemplate(templates, 'elliott', name))}
            />
            <SaveAsDefault key={JSON.stringify(look)} tool={tool} onSave={onSaveDefault} />
            <div className="ml-auto flex gap-2">
              <button type="button" onClick={onCancel} className="btn btn-secondary">
                {t('Annuler')}
              </button>
              <button type="submit" className="btn btn-primary">
                {t('Valider')}
              </button>
            </div>
          </div>
        </form>
      )}
    </Dialog>
  );
}
