import { locale } from '../format.ts';
import { useState } from 'react';
import type { IndicatorTemplate } from '../chart/chart-prefs.ts';
import { entryOf } from '../chart/indicator-catalog.ts';
import { Cross, Menu, NameDialog, StarIcon, toolClass, toolRow } from '../ui.tsx';
import { t } from '../../../shared/i18n.ts';

const TEMPLATES_MENU = 'indicator-templates';
const contents = (template: IndicatorTemplate) =>
  template.indicators.length ? template.indicators.map((s) => entryOf(s.name).short).join(', ') : t('Aucun indicateur');

type Props = {
  templates: readonly IndicatorTemplate[];
  hasIndicators: boolean;
  onSave: (name: string) => void;
  onApply: (id: string) => void;
  onFavorite: (id: string) => void;
  onRemove: (id: string) => void;
  // Named in full beside its icon: a line of a phone's menu.
  named?: boolean;
};

// TradingView's indicator templates: the indicators on screen saved under a name, applied again in one click.
export function IndicatorTemplates({ templates, hasIndicators, onSave, onApply, onFavorite, onRemove, named = false }: Props) {
  const [naming, setNaming] = useState(false);
  const sorted = [...templates].sort((a, b) => Number(b.favorite) - Number(a.favorite) || a.name.localeCompare(b.name, locale()));
  return (
    <>
      <Menu
        id={TEMPLATES_MENU}
        label={t("Modèles d'indicateurs")}
        className={named ? toolRow : toolClass}
        button={
          <>
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round">
              <rect x="2" y="2" width="5" height="5" rx="1" />
              <rect x="9" y="2" width="5" height="5" rx="1" />
              <rect x="2" y="9" width="5" height="5" rx="1" />
              <rect x="9" y="9" width="5" height="5" rx="1" />
            </svg>
            {named && t("Modèles d'indicateurs")}
          </>
        }
      >
        <div className="grid w-64 gap-0.5">
          <p className="px-2 pt-1 pb-1.5 text-2xs text-muted max-desk:hidden">{t("Modèles d'indicateurs")}</p>
          {sorted.length === 0 && <p className="px-2 pb-2 text-2xs text-ink-2">{t("Aucun modèle. Enregistre tes indicateurs pour les réappliquer d'un clic.")}</p>}
          {sorted.map((template) => (
            <div key={template.id} className="group flex items-center gap-1 rounded-control hover:bg-raised">
              <button
                type="button"
                popoverTarget={TEMPLATES_MENU}
                popoverTargetAction="hide"
                onClick={() => onApply(template.id)}
                className="grid min-w-0 flex-1 px-2 py-1.5 text-left text-ink-2 hover:text-ink"
              >
                <span className="truncate">{template.name}</span>
                <span className="truncate text-2xs text-muted" title={contents(template)}>
                  {contents(template)}
                </span>
              </button>
              <button
                type="button"
                aria-pressed={template.favorite}
                aria-label={`${t('{label} :', { label: template.favorite ? t('Retirer des favoris') : t('Mettre en favori') })} ${template.name}`}
                title={template.favorite ? t('Retirer des favoris') : t('Mettre en favori : en tête de la liste')}
                onClick={() => onFavorite(template.id)}
                className={`touch grid size-6 place-items-center rounded-control ${template.favorite ? 'text-warning' : 'text-muted opacity-0 group-hover:opacity-100 pointer-coarse:opacity-100 focus-visible:opacity-100'}`}
              >
                <StarIcon filled={template.favorite} />
              </button>
              <button
                type="button"
                aria-label={t('Supprimer le modèle {name}', { name: template.name })}
                title={t('Supprimer le modèle')}
                onClick={() => onRemove(template.id)}
                className="touch mr-1 grid size-6 place-items-center rounded-control text-muted opacity-0 group-hover:opacity-100 pointer-coarse:opacity-100 hover:text-ink focus-visible:opacity-100"
              >
                <Cross />
              </button>
            </div>
          ))}
          <span className="my-1 h-px bg-rule" aria-hidden="true" />
          <button
            type="button"
            disabled={!hasIndicators}
            popoverTarget={TEMPLATES_MENU}
            popoverTargetAction="hide"
            onClick={() => setNaming(true)}
            className="rounded-control px-2 py-1.5 text-left text-ink-2 hover:bg-raised hover:text-ink disabled:text-muted disabled:hover:bg-transparent"
          >
            {t('Enregistrer les indicateurs actuels…')}
          </button>
        </div>
      </Menu>
      {naming && (
        <NameDialog
          open
          title={t("Nouveau modèle d'indicateurs")}
          initial=""
          placeholder={t('Swing, scalping, tendance…')}
          submit={t('Enregistrer')}
          onClose={() => setNaming(false)}
          existing={templates.map((t) => t.name)}
          // A name already taken replaces that template's indicators.
          onSave={async (name) => onSave(name)}
        />
      )}
    </>
  );
}
