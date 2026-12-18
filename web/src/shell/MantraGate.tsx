import { useState } from 'react';
import { t } from '../../../shared/i18n.ts';
import { parisDay } from '../../../shared/time.ts';
import { dateFormat } from '../format.ts';
import { MANTRA_READ_KEY, useMantra } from './mantra.ts';
import { Dialog, Segmented } from '../ui.tsx';

// The day the mantra is read, in the desk's language: « dimanche 22 novembre ».
const DAY_LONG = dateFormat({ weekday: 'long', day: 'numeric', month: 'long' });
const isQuestion = (line: string) => line.endsWith('?');
type Answer = 'yes' | 'no';

// The mantra, read at the desk's first opening of the day: over the desk, the chart dimmed behind, until its button,
// Enter or Escape. A line ending in a question mark is a question the trader answers by yes or no, each one before the
// button opens; the answers are his own and kept nowhere. A quiet card: the day, a short rule in the set colour, the
// lines one by one, the button alone under a hairline. The day it was read is this browser's (a convenience kept here;
// storage blocked, it is read at each opening). Emptied in the Réglages view, nothing is shown.
export function MantraGate() {
  const [mantra] = useMantra();
  const today = parisDay(Date.now());
  const [read, setRead] = useState(() => {
    try {
      return localStorage.getItem(MANTRA_READ_KEY) === today;
    } catch {
      return false;
    }
  });
  const [answers, setAnswers] = useState<Record<number, Answer>>({});
  // Put away before its questions are answered by the browser itself (a second Escape, which Chrome lets through):
  // shown again.
  const [showing, setShowing] = useState(0);
  const lines = mantra
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  if (read || lines.length === 0) return null;
  const held = lines.some((line, i) => isQuestion(line) && !answers[i]);
  const done = () => {
    if (held) return setShowing((n) => n + 1);
    try {
      localStorage.setItem(MANTRA_READ_KEY, today);
    } catch {
      // Blocked storage: read again at the next opening.
    }
    setRead(true);
  };
  return (
    <Dialog key={showing} open held={held} label={t('Mantra du matin')} onClose={done} className="mt-[16vh] w-[min(640px,calc(100vw-32px))] backdrop:backdrop-blur-[3px]">
      <div className="grid gap-7 px-10 py-9 max-desk:px-6 max-desk:py-7">
        <div className="grid gap-3">
          <p className="text-2xs text-muted first-letter:uppercase">{DAY_LONG.format(Date.now())}</p>
          <span aria-hidden="true" className="h-px w-10 bg-set" />
        </div>
        <div className="grid gap-3.5">
          {lines.map((line, i) =>
            isQuestion(line) ? (
              <div key={i} className="flex items-center justify-between gap-4">
                <p className="text-lg leading-snug text-ink">{line}</p>
                <Segmented
                  label={line}
                  size="sm"
                  className="w-32 shrink-0"
                  options={[
                    { value: 'yes' as const, label: t('Oui') },
                    { value: 'no' as const, label: t('Non') },
                  ]}
                  value={answers[i] ?? null}
                  onChange={(answer: Answer) => setAnswers((current) => ({ ...current, [i]: answer }))}
                />
              </div>
            ) : (
              <p key={i} className="text-lg leading-snug text-ink">
                {line}
              </p>
            ),
          )}
        </div>
        <div className="flex items-center justify-end gap-4 border-t border-rule pt-5">
          <button type="button" disabled={held} onClick={done} className="btn btn-secondary px-6">
            {t("J'honore")}
          </button>
        </div>
      </div>
    </Dialog>
  );
}
