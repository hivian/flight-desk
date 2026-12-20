import type { ReactNode } from 'react';
import type { View } from './views.ts';
import { msg, t, translated } from '../../../shared/i18n.ts';

type NavView = Exclude<View, 'settings'>;
const MAX_COUNTED = 9;

const icon = (path: ReactNode) => (
  <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
    {path}
  </svg>
);

const VIEWS: { value: NavView; label: string; icon: ReactNode }[] = translated([
  { value: 'chart', label: msg('Graphique'), icon: icon(<path d="M5 3v14M5 6h-1.5v6H5M10 2v16M10 5H8.5v8H10M15 4v12M15 7h-1.5v5H15" />) },
  { value: 'trades', label: msg('Trades'), icon: icon(<path d="M3 5h14M3 10h14M3 15h9" />) },
  { value: 'analysis', label: msg('Performance'), icon: icon(<path d="M3 17h14M5 14V9M9 14V4M13 14v-6M17 14v-3" />) },
  { value: 'journal', label: msg('Journal'), icon: icon(<path d="M5 2.5h9.5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5M5 2.5v15M5 2.5H4M5 17.5H4M8 6.5h5M8 9.5h5M8 12.5h3" />) },
  { value: 'lab', label: msg('Labo'), icon: icon(<path d="M8 2h4M9 2v5l-4.5 8a1.5 1.5 0 0 0 1.3 2.3h8.4a1.5 1.5 0 0 0 1.3-2.3L11 7V2M6.5 13h7" />) },
  { value: 'limits', label: msg('Règles'), icon: icon(<path d="M10 2l6 2.5v5c0 4-2.7 6.7-6 8.5-3.3-1.8-6-4.5-6-8.5v-5z M7.5 10l2 2 3.5-4" />) },
]);

// The desk's views, a column of icons down the left of every one of them, as an app's activity bar: the bar at the top
// keeps its room for the chart's tools; the column takes the width of its longest label, the same for every button.
// On a phone, a row under the bar. The journal counts the notes of Hermes not read yet, in his gold as his bubble does.
export function ViewNav({ view, onView, unread = 0 }: { view: View; onView: (view: View) => void; unread?: number }) {
  return (
    <nav aria-label={t('Vues')} className="flex flex-col items-stretch gap-1 border-r border-rule bg-panel px-1 py-2 max-desk:flex-row max-desk:items-stretch max-desk:border-r-0 max-desk:border-b max-desk:py-1">
      <div role="radiogroup" aria-label={t('Vue')} className="contents">
        {VIEWS.map((each) => {
          const selected = each.value === view;
          const count = each.value === 'journal' ? unread : 0;
          const label = count > 0 ? t('Journal, {count} note non lue', { count }) : each.label;
          return (
            <button
              key={each.value}
              type="button"
              role="radio"
              aria-checked={selected}
              aria-label={label}
              title={label}
              onClick={() => onView(each.value)}
              className={`grid min-w-12 justify-items-center gap-0.5 rounded-control px-1.5 py-1.5 text-[11px] leading-none max-desk:min-w-0 max-desk:flex-1 ${selected ? 'bg-raised text-set' : 'text-ink-2 hover:bg-raised hover:text-ink'}`}
            >
              <span className="relative">
                {each.icon}
                {count > 0 && (
                  <span aria-hidden="true" className="absolute -top-1.5 -right-2.5 min-w-4 rounded-full bg-hermes px-1 text-center text-[10px] leading-4 font-bold tabular-nums text-night">
                    {count > MAX_COUNTED ? `${MAX_COUNTED}+` : count}
                  </span>
                )}
              </span>
              <span aria-hidden="true">{each.label}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
