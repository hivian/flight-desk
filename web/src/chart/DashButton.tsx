import type { DrawingDash } from '../../../shared/schemas.ts';
import { msg, t } from '../../../shared/i18n.ts';
import { toolClass } from '../ui.tsx';

// A line's style, drawn as it is (plain, dashed, dotted), the next one on a click: a drawing's in the object tree, an
// indicator line's in its settings.
const DASH_CYCLE: Record<DrawingDash, DrawingDash> = { solid: 'dashed', dashed: 'dotted', dotted: 'solid' };
const DASH_NAME: Record<DrawingDash, string> = { solid: msg('Trait plein'), dashed: msg('Tirets'), dotted: msg('Pointillés') };
const DASH_ARRAY: Record<DrawingDash, string | undefined> = { solid: undefined, dashed: '4 3', dotted: '1 2.5' };

export function DashButton({ dash, onChange, of }: { dash: DrawingDash; onChange: (dash: DrawingDash) => void; of?: string }) {
  const label = of
    ? t('Trait de {line} : {style}, clic pour {next}', { line: of, style: t(DASH_NAME[dash]).toLowerCase(), next: t(DASH_NAME[DASH_CYCLE[dash]]).toLowerCase() })
    : t('Trait : {style}, clic pour {next}', { style: t(DASH_NAME[dash]).toLowerCase(), next: t(DASH_NAME[DASH_CYCLE[dash]]).toLowerCase() });
  return (
    <button type="button" onClick={() => onChange(DASH_CYCLE[dash])} aria-label={label} title={label} className={toolClass}>
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
        <path d="M2 8H14" stroke="currentColor" strokeWidth="1.6" strokeLinecap={dash === 'dotted' ? 'round' : 'butt'} strokeDasharray={DASH_ARRAY[dash]} />
      </svg>
    </button>
  );
}
