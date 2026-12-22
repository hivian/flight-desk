import { msg, t, translated } from '../../../shared/i18n.ts';
import { useId, useRef, type ToggleEvent } from 'react';
import { cssVar } from '../tokens.ts';
import { usePhone } from '../shell/use-phone.ts';
import { SheetGrip } from '../ui.tsx';
import { SERIES_COLORS, type ColorChoice, type ThemedColor } from './indicator-catalog.ts';

const PALETTE_WIDTH = 196;
const PALETTE_GAP = 4;
const COLOR_NAMES = translated<Record<ThemedColor, string>>({
  'series-1': msg('cuivre'),
  'series-2': msg('jaune'),
  'series-3': msg('bleu ciel'),
  'series-4': msg('vert d’eau'),
  'series-5': msg('blanc'),
  'series-6': msg('rouge'),
  'ink-2': msg('gris'),
  'volume-up': msg('gris de hausse'),
  'volume-down': msg('gris de baisse'),
  level: msg('gris des niveaux'),
  profile: msg('bleu du profil'),
  'profile-poc': msg('or du POC'),
  'open-week': msg('bleu de la semaine'),
  'open-month': msg('violet du mois'),
});

const HEX = /^#[0-9a-f]{6}$/i;
export const swatchStyle = (color: ColorChoice | undefined) => ({ background: color === undefined ? 'transparent' : HEX.test(color) ? color : cssVar(color as ThemedColor) });

// TradingView's colour button: it shows the colour in use; its palette offers the validated hues and the system
// picker for any other.
export function ColorPicker({ label, value, onChange }: { label: string; value: ColorChoice | undefined; onChange: (color: ColorChoice) => void }) {
  const menu = useId();
  const phone = usePhone();
  const palette = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const custom = value !== undefined && HEX.test(value) ? (value as `#${string}`) : null;
  // Under the button, its right edge on the button's.
  const place = (event: ToggleEvent<HTMLDivElement>) => {
    const box = trigger.current?.getBoundingClientRect();
    if (event.newState !== 'open' || !box || phone) return;
    event.currentTarget.style.left = `${box.right - PALETTE_WIDTH}px`;
    event.currentTarget.style.top = `${box.bottom + PALETTE_GAP}px`;
  };
  return (
    <>
      <button
        ref={trigger}
        type="button"
        popoverTarget={menu}
        aria-label={t('{label} : {color}', { label, color: value && !custom ? COLOR_NAMES[value as ThemedColor] : (custom ?? t('aucune')) })}
        title={label}
        className="touch flex h-6 w-10 items-center justify-center rounded-control border border-rule bg-raised hover:border-ink-2"
      >
        <span className="h-3 w-6 rounded-[2px]" style={swatchStyle(value)} />
      </button>
      <div ref={palette} id={menu} popover="auto" onBeforeToggle={place} style={phone ? undefined : { width: PALETTE_WIDTH }} className="desk-menu m-0 rounded-control border border-rule bg-panel p-2 shadow-pop">
        <SheetGrip onClose={() => palette.current?.hidePopover()} />
        <div role="radiogroup" aria-label={label} className="grid grid-cols-6 gap-1.5 max-desk:grid-cols-7">
          {SERIES_COLORS.map((color) => (
            <button
              key={color}
              type="button"
              role="radio"
              aria-checked={color === value}
              aria-label={COLOR_NAMES[color]}
              title={COLOR_NAMES[color]}
              popoverTarget={menu}
              popoverTargetAction="hide"
              onClick={() => onChange(color)}
              style={swatchStyle(color)}
              className={`size-6 rounded-[3px] max-desk:h-11 max-desk:w-full ${color === value ? 'ring-2 ring-ink ring-offset-2 ring-offset-panel' : 'hover:ring-1 hover:ring-ink-2'}`}
            />
          ))}
        </div>
        <label className="mt-2 flex cursor-pointer items-center gap-2 rounded-control px-1 py-1 text-2xs text-ink-2 hover:bg-raised">
          <span
            className={`relative size-6 rounded-[3px] ${custom ? 'ring-2 ring-ink ring-offset-2 ring-offset-panel' : 'border border-dashed border-muted'}`}
            style={custom ? { background: custom } : undefined}
          >
            <input
              type="color"
              aria-label={t('{label} : {color}', { label, color: t('autre couleur') })}
              value={custom ?? '#b4b8bc'}
              onChange={(event) => onChange(event.target.value as `#${string}`)}
              className="absolute inset-0 cursor-pointer opacity-0"
            />
          </span>
          {custom ? t('Couleur choisie {color}', { color: custom }) : t('Autre couleur…')}
        </label>
      </div>
    </>
  );
}
