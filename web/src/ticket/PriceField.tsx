import { useId, useState } from 'react';
import { LEVEL_COPY } from '../../../shared/copy.ts';
import { snapToTick, type TickRule } from '../../../shared/risk.ts';
import type { PlanLevel } from '../../../shared/schemas.ts';
import { formatPrice, parseDecimal } from '../format.ts';
import { LEVEL_STYLE } from '../plan-levels.ts';
import { cssVar } from '../tokens.ts';
import { stepPrice } from './price-step.ts';
import { StepButton } from './StepButton.tsx';

export function LineKey({ level }: { level: PlanLevel }) {
  const style = LEVEL_STYLE[level];
  return (
    <svg width="16" height="8" viewBox="0 0 16 8" aria-hidden="true">
      <line
        x1="0"
        y1="4"
        x2="16"
        y2="4"
        stroke={cssVar(style.color)}
        strokeWidth={style.width}
      />
    </svg>
  );
}

type Props = {
  level: PlanLevel;
  value: number;
  hint: string;
  tickOf: TickRule;
  onCommit: (value: number) => void;
};

export function PriceField({ level, value, hint, tickOf, onCommit }: Props) {
  const [draft, setDraft] = useState<string | null>(null);

  const commit = () => {
    if (draft === null) return;
    const parsed = parseDecimal(draft);
    setDraft(null);
    if (parsed !== null) onCommit(snapToTick(parsed, tickOf));
  };

  const { label } = LEVEL_COPY[level];
  const id = useId();
  const step = (direction: 1 | -1) => onCommit(stepPrice(value, direction, tickOf));

  return (
    <div className="grid grid-cols-[16px_64px_minmax(0,1fr)_56px] items-center gap-2 max-desk:grid-cols-[16px_64px_44px_minmax(0,1fr)_44px]">
      <LineKey level={level} />
      <span className="text-ink-2">
        <label htmlFor={id}>{label}</label>
        <span className="block text-2xs text-muted tabular-nums desk:hidden">{hint}</span>
      </span>
      <StepButton label={label} direction={-1} onStep={step} />
      <input
        id={id}
        inputMode="decimal"
        value={draft ?? formatPrice(value, tickOf)}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          // The price alone: in a form (the plan's settings), Enter would submit and close it too.
          if (event.key === 'Enter') {
            event.preventDefault();
            commit();
          }
          if (event.key === 'Escape') setDraft(null);
        }}
        className="w-full field px-2 py-1 text-right tabular-nums"
      />
      <StepButton label={label} direction={1} onStep={step} />
      <span className="text-right text-2xs text-muted tabular-nums max-desk:hidden">{hint}</span>
    </div>
  );
}
