import { useState } from 'react';
import { t } from '../../../shared/i18n.ts';
import { deskDay } from '../../../shared/time.ts';
import { dateFormat } from '../format.ts';
import { MANTRA_READ_KEY, useMantra } from './mantra.ts';
import { Dialog } from '../ui.tsx';

// The day the mantra is read, in the desk's language: « dimanche 22 novembre ».
const DAY_LONG = dateFormat({ weekday: 'long', day: 'numeric', month: 'long' });

// The mantra, read at the desk's first opening of the day: over the desk, the chart dimmed behind, until its button,
// Enter or Escape. A quiet card: the day, a short rule in the set colour, the lines one by one, the button alone under
// a hairline. The day it was read is this browser's (a convenience kept here; storage blocked, it is read at each
// opening). Emptied in the Réglages view, nothing is shown.
export function MantraGate() {
  const [mantra] = useMantra();
  const today = deskDay(Date.now());
  const [read, setRead] = useState(() => {
    try {
      return localStorage.getItem(MANTRA_READ_KEY) === today;
    } catch {
      return false;
    }
  });
  const lines = mantra
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  if (read || lines.length === 0) return null;
  const done = () => {
    try {
      localStorage.setItem(MANTRA_READ_KEY, today);
    } catch {
      // Blocked storage: read again at the next opening.
    }
    setRead(true);
  };
  return (
    <Dialog open label={t('Mantra du matin')} onClose={done} className="in-the-middle mt-[16vh] w-[min(640px,calc(100vw-32px))] backdrop:backdrop-blur-[3px]">
      <div className="grid gap-7 px-10 py-9 max-desk:px-6 max-desk:py-7">
        <div className="grid gap-3">
          <p className="text-2xs text-muted first-letter:uppercase">{DAY_LONG.format(Date.now())}</p>
          <span aria-hidden="true" className="h-px w-10 bg-set" />
        </div>
        <div className="grid gap-3.5">
          {lines.map((line, i) => (
            <p key={i} className="text-lg leading-snug text-ink">
              {line}
            </p>
          ))}
        </div>
        <div className="flex items-center justify-end gap-4 border-t border-rule pt-5">
          <button type="button" onClick={done} className="btn btn-secondary px-6">
            {t("J'honore")}
          </button>
        </div>
      </div>
    </Dialog>
  );
}
