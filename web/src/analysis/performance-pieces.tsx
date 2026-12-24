import type { ReactNode } from 'react';
import { NO_VALUE } from '../format.ts';
import { Figure } from '../ui.tsx';
import { t } from '../../../shared/text.ts';

export const dash = NO_VALUE;
export const RATIO_DECIMALS = 2;

// How a figure moved against the period before: better or worse, which for a drawdown is the other way round.
export function Delta({ now, before, render, lowerIsBetter }: { now: number | null; before: number | null; render: (v: number) => string; lowerIsBetter?: boolean }) {
  if (now === null || before === null || now === before) return null;
  const better = lowerIsBetter ? now < before : now > before;
  return <span className={`text-2xs ${better ? 'text-good-ink' : 'text-critical-ink'}`}>{t('{change} vs previous', { change: render(now - before) })}</span>;
}

// A figure of the grid, with how it moved against the period before.
export const Tile = ({ delta, ...figure }: { label: string; value: ReactNode; hint: string; delta?: ReactNode }) => (
  <Figure ruled {...figure}>
    {delta}
  </Figure>
);

// One of the page's three parts: what it is, what it is for in a line when the title does not say it, and its controls on its right, so that they
// show what they act on.
export function Block({ id, title, lead, controls, children }: { id: string; title: string; lead?: string; controls?: ReactNode; children: ReactNode }) {
  return (
    // Reached from the page's row of anchors: it stops under that sticky row, not behind it.
    <section aria-labelledby={id} className="grid scroll-mt-12 grid-cols-1 gap-5 py-8 first:pt-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="grid gap-0.5">
          <h2 id={id} className="text-base font-bold text-ink">
            {title}
          </h2>
          {lead && <p className="max-w-prose text-2xs text-ink-2">{lead}</p>}
        </div>
        {controls}
      </header>
      {children}
    </section>
  );
}

