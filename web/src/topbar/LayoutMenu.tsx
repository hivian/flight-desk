import { useState } from 'react';
import type { Layout } from '../shell/layouts.ts';
import { Cross, Menu, NameDialog, toolClass, toolRow } from '../ui.tsx';
import { t } from '../../../shared/text.ts';

const LAYOUTS_MENU = 'layouts-menu';
const contents = (layout: Layout) => {
  const chart = layout.chart as { period?: unknown; indicators?: unknown[] };
  const parts = [layout.page.symbol, typeof chart.period === 'string' ? chart.period : null, Array.isArray(chart.indicators) ? t('{count} indicators', { count: chart.indicators.length }) : null];
  return parts.filter((p) => p !== null && p !== '').join(' · ');
};

type Props = {
  layouts: readonly Layout[];
  onSave: (name: string) => void;
  onApply: (layout: Layout) => void;
  onRemove: (name: string) => void;
  // Named in full beside its icon: a line of a phone's menu.
  named?: boolean;
};

// TradingView's layouts: the whole screen saved under a name, back in one click.
export function LayoutMenu({ layouts, onSave, onApply, onRemove, named = false }: Props) {
  const [naming, setNaming] = useState(false);
  return (
    <>
      <Menu
        id={LAYOUTS_MENU}
        label="Layouts"
        className={named ? toolRow : toolClass}
        button={
          <>
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round">
              <rect x="2" y="2" width="12" height="12" rx="1.5" />
              <path d="M2 6h12M10 6v8" />
            </svg>
            {named && 'Layouts'}
          </>
        }
      >
        <div className="grid w-64 gap-0.5">
          <p className="px-2 pt-1 pb-1.5 text-2xs text-muted max-desk:hidden">Layouts</p>
          {layouts.length === 0 && <p className="px-2 pb-2 text-2xs text-ink-2">None yet. A layout keeps the symbol, timeframe, indicators and right column.</p>}
          {layouts.map((layout) => (
            <div key={layout.name} className="group flex items-center gap-1 rounded-control hover:bg-raised">
              <button
                type="button"
                popoverTarget={LAYOUTS_MENU}
                popoverTargetAction="hide"
                onClick={() => onApply(layout)}
                className="grid min-w-0 flex-1 px-2 py-1.5 text-left text-ink-2 hover:text-ink"
              >
                <span className="truncate">{layout.name}</span>
                <span className="truncate text-2xs text-muted" title={contents(layout)}>
                  {contents(layout)}
                </span>
              </button>
              <button
                type="button"
                aria-label={t('Delete layout {name}', { name: layout.name })}
                            title="Delete layout"
                onClick={() => onRemove(layout.name)}
                className="touch mr-1 grid size-6 place-items-center rounded-control text-muted opacity-0 group-hover:opacity-100 pointer-coarse:opacity-100 hover:text-ink focus-visible:opacity-100"
              >
                <Cross />
              </button>
            </div>
          ))}
          <span className="my-1 h-px bg-rule" aria-hidden="true" />
          <button type="button" popoverTarget={LAYOUTS_MENU} popoverTargetAction="hide" onClick={() => setNaming(true)} className="rounded-control px-2 py-1.5 text-left text-ink-2 hover:bg-raised hover:text-ink">
            Save layout…
          </button>
        </div>
      </Menu>
      {naming && (
        <NameDialog
          open
          title="New layout"
          initial=""
          placeholder="Scalping, swing, evening review…"
          submit="Save"
          onClose={() => setNaming(false)}
          existing={layouts.map((l) => l.name)}
          // A name already taken replaces that layout.
          onSave={async (name) => onSave(name)}
        />
      )}
    </>
  );
}
