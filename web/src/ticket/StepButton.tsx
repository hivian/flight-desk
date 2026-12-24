import { t } from '../../../shared/text.ts';
import { usePhone } from '../shell/use-phone.ts';

// Beside a price on a phone, a step up or down without the keyboard over the ticket; nothing on the desk.
export function StepButton({ label, direction, onStep }: { label: string; direction: 1 | -1; onStep: (direction: 1 | -1) => void }) {
  if (!usePhone()) return null;
  return (
    <button type="button" aria-label={direction > 0 ? t('{price}: higher', { price: label }) : t('{price}: lower', { price: label })} onClick={() => onStep(direction)} className="btn btn-secondary px-0 text-figure">
      {direction > 0 ? '+' : '−'}
    </button>
  );
}
