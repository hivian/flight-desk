import { t } from '../../../shared/i18n.ts';
import { useId, useState } from 'react';
import { createPortal } from 'react-dom';
import { Cross, Menu, NameDialog } from '../ui.tsx';

type Props<S> = {
  templates: readonly { name: string; style: S }[];
  onApply: (style: S) => void;
  onDefault: () => void;
  onSave: (name: string) => void;
  onRemove: (name: string) => void;
};

const itemClass = 'rounded-control px-2 py-1.5 text-left text-ink-2 hover:bg-raised hover:text-ink';

// TradingView's template button under a drawing tool's settings: the settings as they are saved under a name, a saved
// template or the tool's defaults applied in one click.
export function ToolTemplateMenu<S>({ templates, onApply, onDefault, onSave, onRemove }: Props<S>) {
  const menu = useId();
  const [naming, setNaming] = useState(false);
  return (
    <>
      <Menu
        id={menu}
        label={t('Modèles')}
        button={
          <>
            {t('Modèle')}
            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4">
              <path d="M2 4l3 3 3-3" />
            </svg>
          </>
        }
      >
        <div className="grid w-60 gap-0.5">
          <button type="button" popoverTarget={menu} popoverTargetAction="hide" onClick={() => setNaming(true)} className={itemClass}>
            {t('Enregistrer sous…')}
          </button>
          <button type="button" popoverTarget={menu} popoverTargetAction="hide" onClick={onDefault} className={itemClass}>
            {t('Valeurs par défaut')}
          </button>
          {templates.length > 0 && <span className="my-1 h-px bg-rule" aria-hidden="true" />}
          {templates.map((template) => (
            <div key={template.name} className="group flex items-center gap-1 rounded-control hover:bg-raised">
              <button
                type="button"
                popoverTarget={menu}
                popoverTargetAction="hide"
                onClick={() => onApply(template.style)}
                className="min-w-0 flex-1 truncate px-2 py-1.5 text-left text-ink-2 hover:text-ink"
              >
                {template.name}
              </button>
              <button
                type="button"
                aria-label={t('Supprimer le modèle {name}', { name: template.name })}
                title={t('Supprimer le modèle')}
                onClick={() => onRemove(template.name)}
                className="mr-1 grid size-6 place-items-center rounded-control text-muted opacity-0 group-hover:opacity-100 hover:text-ink focus-visible:opacity-100"
              >
                <Cross />
              </button>
            </div>
          ))}
        </div>
      </Menu>
      {/* Out of the settings' form in the page: a form holds no other. */}
      {naming &&
        createPortal(
          <NameDialog
            open
            title={t('Nouveau modèle')}
            initial=""
            placeholder={t('Fibo court terme, vagues primaires…')}
            submit="Enregistrer"
            onClose={() => setNaming(false)}
            existing={templates.map((t) => t.name)}
            // A name already taken replaces that template.
            onSave={async (name) => onSave(name)}
          />,
          document.body,
        )}
    </>
  );
}
