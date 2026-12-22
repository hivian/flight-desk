import { useState } from 'react';
import { CATEGORIES, entryOf, INDICATOR_NAMES, paramsText, type Category, type IndicatorName, type IndicatorSetting } from '../chart/indicator-catalog.ts';
import { usePhone } from '../shell/use-phone.ts';
import { Cross, Dialog } from '../ui.tsx';
import { t } from '../../../shared/i18n.ts';

type Filter = Category | 'active';
// Opened on a chart without indicators: the first family.
const FIRST_CATEGORY = (Object.keys(CATEGORIES) as Category[])[0]!;
// Searched without accents: « moyenne » typed « moyènne » finds it all the same.
const fold = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

type Props = {
  open: boolean;
  settings: readonly IndicatorSetting[];
  onAdd: (name: IndicatorName) => void;
  onRemove: (name: IndicatorName) => void;
  onSettings: (name: IndicatorName) => void;
  onClose: () => void;
};

export function IndicatorCatalog(props: Props) {
  return (
    <Dialog open={props.open} label={t('Indicateurs')} onClose={props.onClose} className="mt-[9vh] w-[min(760px,calc(100vw-32px))]">
      <CatalogPanel {...props} />
    </Dialog>
  );
}

function CatalogPanel({ settings, onAdd, onRemove, onSettings, onClose }: Props) {
  const phone = usePhone();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>(settings.length > 0 ? 'active' : FIRST_CATEGORY);
  const wanted = fold(query.trim());
  const setting = (name: IndicatorName) => settings.find((s) => s.name === name);
  const shown = INDICATOR_NAMES.filter((name) => {
    const entry = entryOf(name);
    if (wanted) return [entry.label, entry.short, entry.description, name].some((text) => fold(text).includes(wanted));
    return filter === 'active' ? setting(name) !== undefined : entry.category === filter;
  });
  const filters: { value: Filter; label: string; count?: number }[] = [
    { value: 'active', label: t('Sur le graphique'), count: settings.length },
    ...(Object.keys(CATEGORIES) as Category[]).map((value) => ({ value, label: CATEGORIES[value] })),
  ];
  const pick = (next: Filter) => {
    setFilter(next);
    setQuery('');
  };

  return (
    <div className="flex h-[min(560px,80vh)] flex-col max-desk:h-(--sheet)">
      <div className="flex items-center gap-3 border-b border-rule px-4 py-3">
        {/* A window opened gives the focus to what comes first in it: on a phone its title, or the search's keyboard would
            cover the list before it is read. */}
        <h2 tabIndex={phone ? -1 : undefined} className="font-bold focus:outline-none">
          {t('Indicateurs')}
        </h2>
        <input
          autoFocus
          type="search"
          aria-label={t('Chercher un indicateur')}
          placeholder={t('Chercher : RSI, moyenne, volume…')}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          className="touch min-w-0 flex-1 rounded-control border border-rule bg-raised px-2.5 py-1 placeholder:text-muted focus:border-set focus:outline-none"
        />
        <button type="button" onClick={onClose} aria-label={t('Fermer')} className="touch rounded-control px-1.5 text-ink-2 hover:bg-raised hover:text-ink">
          <Cross />
        </button>
      </div>
      {phone && (
        <div className="border-b border-rule px-4 py-2">
          <select aria-label={t("Familles d'indicateurs")} value={filter} onChange={(event) => pick(event.target.value as Filter)} className="touch field w-full px-2">
            {filters.map((f) => (
              <option key={f.value} value={f.value}>
                {f.count === undefined ? f.label : `${f.label} (${f.count})`}
              </option>
            ))}
          </select>
        </div>
      )}
      <div className="grid min-h-0 flex-1 desk:grid-cols-[11rem_minmax(0,1fr)]">
        <nav aria-label={t("Familles d'indicateurs")} className="border-r border-rule py-2 max-desk:hidden">
          {filters.map((f) => {
            const selected = !wanted && filter === f.value;
            return (
              <button
                key={f.value}
                type="button"
                aria-pressed={selected}
                onClick={() => pick(f.value)}
                className={`flex w-full items-baseline justify-between border-l-2 px-4 py-1.5 text-left ${
                  selected ? 'border-set bg-raised text-ink' : 'border-transparent text-ink-2 hover:text-ink'
                }`}
              >
                {f.label}
                {f.count !== undefined && <span className="text-2xs tabular-nums text-muted">{f.count}</span>}
              </button>
            );
          })}
        </nav>
        <ul className="min-h-0 overflow-y-auto">
          {shown.length === 0 && (
            <li className="px-4 py-6 text-ink-2">
              {wanted ? t('Aucun indicateur pour « {query} ».', { query: query.trim() }) : t('Aucun indicateur sur le graphique : choisis-en un dans une famille.')}
            </li>
          )}
          {shown.map((name) => {
            const entry = entryOf(name);
            const on = setting(name);
            return (
              <li key={name} className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-4 max-desk:grid-cols-1 max-desk:gap-2 border-b border-rule px-4 py-2.5">
                <div className="min-w-0">
                  <p className="text-ink">
                    {entry.label}
                    {on && <span className="ml-2 text-2xs text-muted tabular-nums">{[entry.short, paramsText(on)].filter(Boolean).join(' ')}</span>}
                  </p>
                  <p className="mt-0.5 text-2xs text-ink-2">{entry.description}</p>
                </div>
                <div className="flex gap-1.5 pt-0.5">
                  {on ? (
                    <>
                      <button type="button" onClick={() => onSettings(name)} className="btn btn-secondary btn-sm">
                        {t('Réglages')}
                      </button>
                      <button type="button" onClick={() => onRemove(name)} className="btn btn-secondary btn-sm hover:!border-critical hover:!text-critical-ink">
                        {t('Retirer')}
                      </button>
                    </>
                  ) : (
                    <button type="button" onClick={() => onAdd(name)} className="btn btn-primary btn-sm">
                      {t('Ajouter')}
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
