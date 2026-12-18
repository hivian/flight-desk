import { Dialog } from '../ui.tsx';
import type { VwapLook } from './rect.ts';
import { SettingsFooter } from './SaveAsDefault.tsx';
import { t } from '../../../shared/i18n.ts';

type Props = { look: VwapLook | null; tool: string | null; onChange: (look: VwapLook) => void; onSaveDefault: () => void; onCancel: () => void; onDone: () => void };
const BANDS = [1, 2] as const;

// An anchored VWAP's settings, for the one double-clicked: its bands at one and two standard deviations, each shown
// or not. The drawing follows each change; cancelling puts it back.
export function VwapSettings({ look, tool, onChange, onSaveDefault, onCancel, onDone }: Props) {
  return (
    <Dialog open={look !== null} label={t('VWAP ancré')} onClose={onCancel} movable className="mt-[8vh] w-[min(360px,calc(100vw-32px))]">
      {look && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            onDone();
          }}
          className="grid gap-4 p-4"
        >
          <h2 className="font-bold text-ink">{t('VWAP ancré')}</h2>
          <fieldset className="grid gap-2">
            <legend className="mb-1 text-2xs text-ink-2">{t('Bandes d’écart-type')}</legend>
            {BANDS.map((k) => (
              <label key={k} className="flex items-center gap-2 text-ink-2">
                <input
                  type="checkbox"
                  checked={look.bands.includes(k)}
                  onChange={(event) => onChange({ bands: BANDS.filter((each) => (each === k ? event.target.checked : look.bands.includes(each))) })}
                  className="accent-[var(--color-set)]"
                />
                ±{k}σ
              </label>
            ))}
          </fieldset>
          <SettingsFooter look={look} tool={tool} onSaveDefault={onSaveDefault} onCancel={onCancel} />
        </form>
      )}
    </Dialog>
  );
}
