import { useState } from 'react';
import type { Period } from '../../../shared/schemas.ts';
import { byLength, isPreset, presetUnder } from '../../../shared/periods.ts';
import { Cross, Dialog, Menu, StarIcon } from '../ui.tsx';
import { parsePeriod, periodFamilies, periodShort, periodTitle, typedExamples } from './periods.ts';
import { t } from '../../../shared/i18n.ts';

const MENU_ID = 'period-menu';

type Props = {
  period: Period;
  favorites: readonly Period[];
  onChange: (period: Period) => void;
  onFavorites: (favorites: Period[]) => void;
  // How many units a narrow bar holds: the first ones, the one on screen always among them, the others in the menu. One
  // alone is written on the menu's own button.
  fits?: number;
};

// TradingView's interval control: the favourite units in the bar, every unit in the menu, a star to pin one.
export function PeriodPicker({ period, favorites, onChange, onFavorites, fits }: Props) {
  const [asking, setAsking] = useState(false);
  // The unit on screen stays in the bar even when it is not a favourite.
  const pinned = [...new Set([...favorites, period])].sort(byLength);
  const first = pinned.slice(0, fits);
  const shown = first.includes(period) ? first : [...first.slice(0, -1), period];
  const alone = fits === 1;
  const toggleFavorite = (p: Period) =>
    onFavorites(favorites.includes(p) ? favorites.filter((f) => f !== p) : [...favorites, p].sort(byLength));
  // The trader's own interval, gone from the menu and the bar; the chart leaves it for the desk's nearest one under it.
  const remove = (own: Period) => {
    if (own === period) onChange(presetUnder(own));
    onFavorites(favorites.filter((f) => f !== own));
  };

  return (
    <div className={`flex items-center ${fits && !alone ? 'min-w-0 flex-1' : ''}`}>
      {!alone && (
        <div role="radiogroup" aria-label={t('Unité de temps')} className={`flex items-center ${fits ? 'min-w-0 flex-1' : ''}`}>
          {shown.map((p) => {
            const selected = p === period;
            return (
              <button
                key={p}
                type="button"
                role="radio"
                aria-checked={selected}
                aria-label={periodTitle(p)}
                title={periodTitle(p)}
                onClick={() => onChange(p)}
                className={`touch h-7 rounded-control px-1.5 tabular-nums ${fits ? 'min-w-0! flex-1 text-sm' : ''} ${
                  selected ? 'font-bold text-set' : favorites.includes(p) ? 'text-ink-2 hover:bg-raised hover:text-ink' : 'text-muted italic'
                }`}
              >
                {periodShort(p)}
              </button>
            );
          })}
        </div>
      )}
      <Menu
        id={MENU_ID}
        label={alone ? t('Unité de temps : {period}', { period: periodTitle(period) }) : t('Toutes les unités de temps')}
        button={
          <>
            {alone && <span className="tabular-nums">{periodShort(period)}</span>}
            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
              <path d="M2 3.5l3 3 3-3" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </>
        }
      >
        <div className="grid w-60 gap-1 py-1">
          <button
            type="button"
            popoverTarget={MENU_ID}
            popoverTargetAction="hide"
            onClick={() => setAsking(true)}
            className="touch border-b border-rule px-2 pt-1 pb-2 text-left text-ink-2 hover:bg-raised hover:text-ink"
          >
            {t('Autre…')}
          </button>
          {periodFamilies([...favorites, period]).map((family) => (
            <div key={family.label} role="group" aria-label={family.label}>
              <p className="px-2 pt-1.5 pb-1 text-2xs text-muted">{family.label}</p>
              {family.periods.map((p) => {
                const favorite = favorites.includes(p);
                return (
                  <div key={p} className={`flex items-center rounded-control hover:bg-raised ${p === period ? 'text-set' : 'text-ink-2'}`}>
                    <button
                      type="button"
                      popoverTarget={MENU_ID}
                      popoverTargetAction="hide"
                      onClick={() => onChange(p)}
                      className="touch flex-1 px-2 py-1.5 text-left"
                    >
                      {periodTitle(p)}
                    </button>
                    {isPreset(p) ? (
                      <button
                        type="button"
                        aria-pressed={favorite}
                        aria-label={favorite ? t('Retirer {period} de la barre', { period: periodTitle(p) }) : t('Épingler {period} dans la barre', { period: periodTitle(p) })}
                        title={favorite ? t('Retirer de la barre') : t('Épingler dans la barre')}
                        onClick={() => toggleFavorite(p)}
                        className={`touch grid place-items-center px-2 py-1.5 ${favorite ? 'text-warning' : 'text-muted hover:text-ink'}`}
                      >
                        <StarIcon filled={favorite} />
                      </button>
                    ) : (
                      <button
                        type="button"
                        aria-label={t('Retirer {period} de la liste', { period: periodTitle(p) })}
                        title={t('Retirer de la liste')}
                        onClick={() => remove(p)}
                        className="touch grid place-items-center px-2 py-1.5 text-muted hover:text-ink"
                      >
                        <Cross />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          ))}
          <p className="px-2 text-2xs text-muted max-desk:hidden">{t('Astuce : tape 5, 45 ou J sur le graphique.')}</p>
        </div>
      </Menu>
      <PeriodPrompt
        typed={asking ? '' : null}
        onChange={(chosen) => {
          onChange(chosen);
          if (!favorites.includes(chosen)) toggleFavorite(chosen);
        }}
        onClose={() => setAsking(false)}
      />
    </div>
  );
}

// Any interval, typed: opened by a digit on the chart or from the menu. Entrée applies it once it names a unit.
export function PeriodPrompt({ typed, onChange, onClose }: { typed: string | null; onChange: (period: Period) => void; onClose: () => void }) {
  return (
    <Dialog open={typed !== null} label={t("Changer d'unité de temps")} onClose={onClose} className="mt-[30vh] w-80">
      {typed !== null && <Prompt typed={typed} onChange={onChange} onClose={onClose} />}
    </Dialog>
  );
}

function Prompt({ typed, onChange, onClose }: { typed: string; onChange: (period: Period) => void; onClose: () => void }) {
  const [text, setText] = useState(typed);
  const period = parsePeriod(text);
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (!period) return;
        onChange(period);
        onClose();
      }}
      className="flex items-center gap-3 px-4 py-3"
    >
      <input
        autoFocus
        aria-label={t('Unité de temps')}
        placeholder={typedExamples()}
        value={text}
        onChange={(event) => setText(event.target.value)}
        spellCheck={false}
        className="min-w-0 flex-1 bg-transparent text-[22px] leading-8 font-bold text-ink placeholder:text-sm placeholder:font-normal placeholder:text-muted focus:outline-none"
      />
      {period ? (
        <>
          <span className="text-ink-2">{periodTitle(period)}</span>
          <button type="submit" aria-label={t('Appliquer')} className="touch rounded-control border border-rule px-1.5 text-2xs text-muted hover:bg-raised hover:text-ink">
            ↵
          </button>
        </>
      ) : (
        text.trim() !== '' && <span className="text-2xs text-muted">{t('Unité de temps non valable')}</span>
      )}
    </form>
  );
}
