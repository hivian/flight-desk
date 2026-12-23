import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { t } from '../../../shared/i18n.ts';

// Let go short of this share of the way, the thumb goes back and nothing leaves.
const SENT_AT = 0.92;
const KNOB_PX = 56;
const KEY_STEP = 0.1;

type Props = {
  // The order in a few words, over the gesture; none where the screen already says it.
  label?: string;
  // Said in the gesture's place while nothing may leave yet.
  waiting?: string | null;
  disabled: boolean;
  // Real money: the thumb in red, as the button it stands for.
  danger: boolean;
  onSend: () => void;
};

// What sends an order on a phone: a thumb slid all the way across. A tap never does, wherever it lands: a pocket or a
// scroll makes one. Held back meanwhile (the price moved past the stop), it returns to its start.
export function SlideToSend({ label, waiting = null, disabled, danger, onSend }: Props) {
  const track = useRef<HTMLDivElement>(null);
  const from = useRef<number | null>(null);
  const [at, setAt] = useState(0);
  const back = () => {
    from.current = null;
    setAt(0);
  };
  useEffect(() => {
    if (disabled) back();
  }, [disabled]);
  const reach = (event: PointerEvent) => {
    const room = (track.current?.clientWidth ?? 0) - KNOB_PX;
    return from.current === null || room <= 0 ? 0 : Math.min(1, Math.max(0, (event.clientX - from.current) / room));
  };
  const release = (reached: number) => {
    back();
    if (reached < SENT_AT || disabled) return;
    navigator.vibrate?.(12);
    onSend();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const next = { ArrowRight: at + KEY_STEP, ArrowLeft: at - KEY_STEP, End: 1, Home: 0 }[event.key];
    if (next === undefined || disabled) return;
    event.preventDefault();
    if (next >= SENT_AT) release(next);
    else setAt(Math.max(0, next));
  };
  const hint = waiting ?? t('Glisse pour envoyer');
  return (
    <div ref={track} className={`relative h-14 overflow-hidden rounded-control border bg-field select-none ${disabled ? 'border-rule' : 'border-edge'}`}>
      <span className="absolute inset-y-0 right-2 left-[64px] grid content-center text-center leading-tight" style={{ opacity: 1 - at }}>
        {/* Tight, for two lines and the hint to fit: squeezed, the second one lost its commas' tails and 140,30 read 140.30. */}
        {label && <span className={`line-clamp-2 pb-0.5 leading-[1.1] font-bold ${disabled ? 'text-muted' : 'text-ink'}`}>{label}</span>}
        <span className={label ? 'text-2xs leading-none text-muted' : `text-base font-bold ${disabled ? 'text-muted' : 'text-ink'}`}>{hint}</span>
      </span>
      <div
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={label ? `${label}. ${hint}` : hint}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(at * 100)}
        aria-disabled={disabled}
        onKeyDown={onKeyDown}
        onPointerDown={(event) => {
          if (disabled || event.button !== 0) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          from.current = event.clientX;
        }}
        onPointerMove={(event) => from.current !== null && setAt(reach(event))}
        onPointerUp={(event) => from.current !== null && release(reach(event))}
        onPointerCancel={back}
        // The page does not scroll under the thumb.
        className={`absolute inset-y-0 left-0 grid touch-none place-items-center ${disabled ? 'bg-raised text-muted' : danger ? 'cursor-grab bg-critical text-on-critical' : 'cursor-grab bg-primary text-on-primary'}`}
        style={{ width: KNOB_PX, left: `calc(${at} * (100% - ${KNOB_PX}px))` }}
      >
        <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M6 6l6 6-6 6M13 6l6 6-6 6" />
        </svg>
      </div>
    </div>
  );
}
