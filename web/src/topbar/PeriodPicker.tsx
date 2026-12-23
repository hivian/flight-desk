import { useState } from 'react';
import type { Period } from '../../../shared/schemas.ts';
import { byLength } from '../../../shared/periods.ts';
import { Dialog, Menu, StarIcon } from '../ui.tsx';
import { OWN_UNITS, parsePeriod, periodFamilies, periodShort, periodTitle, typedExamples } from './periods.ts';
import { t } from '../../../shared/i18n.ts';

const MENU_ID = 'period-menu';

type Props = {
  period: Period;
  favorites: readonly Period[];
  onChange: (period: Period) => void;
  onFavorites: (favorites: Period[]) => void;
  // How many units a narrow bar holds: the first ones, the one on screen always among them, the others in the menu.
  fits?: number;
};

// TradingView's interval control: the favourite units in the bar, every unit in the menu, a star to pin one.
export function PeriodPicker({ period, favorites, onChange, onFavorites, fits }: Props) {
  // The unit on screen stays in the bar even when it is not a favourite.
  const pinned = [...new Set([...favorites, period])].sort(byLength);
  const first = pinned.slice(0, fits);
  const shown = first.includes(period) ? first : [...first.slice(0, -1), period];
  const toggleFavorite = (p: Period) =>
    onFavorites(favorites.includes(p) ? favorites.filter((f) => f !== p) : [...favorites, p].sort(byLength));

  return (
    <div className={`flex items-center ${fits ? 'min-w-0 flex-1' : ''}`}>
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
      <Menu
        id={MENU_ID}
        label={t('Toutes les unités de temps')}
        button={
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            <path d="M2 3.5l3 3 3-3" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        }
      >
        <div className="grid w-60 gap-1 py-1">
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
                  </div>
                );
              })}
            </div>
          ))}
          <OwnPeriod
            onChoose={(own) => {
              onChange(own);
              if (!favorites.includes(own)) toggleFavorite(own);
              document.getElementById(MENU_ID)?.hidePopover();
            }}
          />
          <p className="px-2 text-2xs text-muted max-desk:hidden">{t('Astuce : tape 5, 45 ou J sur le graphique.')}</p>
        </div>
      </Menu>
    </div>
  );
}

// The trader's own interval, a count and its unit: shown on the chart, and pinned in the bar.
function OwnPeriod({ onChoose }: { onChoose: (period: Period) => void }) {
  const [count, setCount] = useState('');
  const [unit, setUnit] = useState<(typeof OWN_UNITS)[number]['unit']>('m');
  const period = /^\d+$/.test(count) ? parsePeriod(`${count}${unit}`) : null;
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (!period) return;
        onChoose(period);
        setCount('');
      }}
      className="mt-1 border-t border-rule px-2 pt-2 pb-1"
    >
      <p className="pb-1.5 text-2xs text-muted">{t('Ajouter ton unité de temps')}</p>
      <div className="flex items-center gap-1.5">
        <input aria-label={t('Durée d’une bougie')} inputMode="numeric" placeholder="45" value={count} onChange={(event) => setCount(event.target.value)} className="field w-14 px-2 py-0.5 text-right tabular-nums" />
        <select aria-label={t('Unité de la durée')} value={unit} onChange={(event) => setUnit(event.target.value as typeof unit)} className="field min-w-0 flex-1 px-2 py-0.5">
          {OWN_UNITS.map((each) => (
            <option key={each.unit} value={each.unit}>
              {each.label}
            </option>
          ))}
        </select>
        <button type="submit" disabled={!period} className="touch h-7 rounded-control border border-edge px-2 text-ink-2 hover:bg-raised hover:text-ink disabled:opacity-50">
          {t('OK')}
        </button>
      </div>
    </form>
  );
}

// Opened by typing a digit on the chart: Entrée applies what was typed when it names a unit.
export function PeriodPrompt({ typed, onChange, onClose }: { typed: string | null; onChange: (period: Period) => void; onClose: () => void }) {
  return (
    <Dialog open={typed !== null} label={t("Changer d'unité de temps")} onClose={onClose} className="mt-[30vh] w-64">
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
      className="grid gap-1 px-4 py-3"
    >
      <label htmlFor="period-prompt" className="text-2xs text-muted">
        {t('Unité de temps')}
      </label>
      <input
        id="period-prompt"
        autoFocus
        value={text}
        onChange={(event) => setText(event.target.value)}
        spellCheck={false}
        className="bg-transparent text-[22px] leading-8 font-bold text-ink focus:outline-none"
      />
      <p className={`text-2xs ${period ? 'text-set' : 'text-muted'}`}>
        {period ? t("{period} : Entrée pour l'appliquer", { period: periodTitle(period) }) : typedExamples()}
      </p>
    </form>
  );
}
