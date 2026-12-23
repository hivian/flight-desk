import type { ReactNode } from 'react';
import type { View } from './views.ts';
import { Caduceus } from '../analyses/AnalysesPanel.tsx';
import { Menu, toolRow } from '../ui.tsx';
import { msg, t, translated } from '../../../shared/i18n.ts';
import { LAB_ENABLED } from '../../../shared/lab.ts';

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
  ...(LAB_ENABLED ? [{ value: 'lab' as const, label: msg('Labo'), icon: icon(<path d="M8 2h4M9 2v5l-4.5 8a1.5 1.5 0 0 0 1.3 2.3h8.4a1.5 1.5 0 0 0 1.3-2.3L11 7V2M6.5 13h7" />) }] : []),
  { value: 'limits', label: msg('Règles'), icon: icon(<path d="M10 2l6 2.5v5c0 4-2.7 6.7-6 8.5-3.3-1.8-6-4.5-6-8.5v-5z M7.5 10l2 2 3.5-4" />) },
]);

// The phone's own: « Maintenant », the lists, which stand beside the chart on the desk, Hermes, whose window opens over it
// there, and the views that look back, together under « Carnet ». What is set or studied less often is behind the gear.
export type Front = 'now' | 'lists' | 'hermes';
const FRONTS: { value: Exclude<Front, 'hermes'>; label: string; icon: ReactNode }[] = translated([
  { value: 'now', label: msg('Maintenant'), icon: icon(<path d="M3.5 14.5a7 7 0 1 1 13 0M10 12.5l3.5-4.5M10 12.5h.01" />) },
  { value: 'lists', label: msg('Valeurs'), icon: icon(<path d="M3 5h9M3 10h9M3 15h9M15.5 4v5M13.5 7l2 2 2-2" />) },
]);
export const BOOK = ['trades', 'analysis', 'journal'] as const;
export const inBook = (view: View): view is (typeof BOOK)[number] => (BOOK as readonly View[]).includes(view);
export const GearIcon = ({ size = 16 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
  </svg>
);
const MORE: readonly View[] = LAB_ENABLED ? ['limits', 'lab', 'settings'] : ['limits', 'settings'];
const MORE_MENU = 'more-views';

const item = 'touch grid min-w-12 justify-items-center content-center gap-0.5 rounded-control px-1.5 py-1.5 text-[11px] leading-none max-desk:min-w-0 max-desk:flex-1 max-desk:px-0.5 max-desk:text-[12px]';
const look = (selected: boolean) => (selected ? 'bg-raised text-set max-desk:bg-transparent' : 'text-ink-2 hover:bg-raised hover:text-ink');

// A view's icon and what waits to be read there, in Hermes' gold as his bubble counts it.
const counted = (drawn: ReactNode, count: number) => (
  <span className="relative">
    {drawn}
    {count > 0 && (
      <span aria-hidden="true" className="absolute -top-1.5 -right-2.5 min-w-4 rounded-full bg-hermes px-1 text-center text-[10px] leading-4 font-bold tabular-nums text-night">
        {count > MAX_COUNTED ? `${MAX_COUNTED}+` : count}
      </span>
    )}
  </span>
);

type Props = {
  view: View;
  onView: (view: View) => void;
  unread?: number;
  // On a phone, Hermes at work on the chart, and his answers come in while his page was closed.
  hermes: { pending: boolean; unread: number };
  // On a phone, what stands in the chart's place.
  front: Front | null;
  onFront: (front: Front) => void;
};

// The desk's views, a column of icons down the left of every one of them, as an app's activity bar: the bar at the top
// keeps its room for the chart's tools; the column takes the width of its longest label, the same for every button.
// On a phone, a row at the foot of the screen, under the thumb: « Maintenant », the lists, the chart, Hermes and the
// « Carnet » (the trades, or his notes when some are to be read); the others are behind the gear, at the top. The journal
// counts the notes of Hermes not read yet.
export function ViewNav({ view, onView, unread = 0, hermes, front, onFront }: Props) {
  const book = inBook(view);
  const notes = unread > 0 ? `, ${t('{count} note de Hermes à lire', { count: unread })}` : '';
  const asked = hermes.pending ? `, ${t('Hermes analyse le graphique…')}` : hermes.unread > 0 ? `, ${t('{count} réponse de Hermes à lire', { count: hermes.unread })}` : '';
  return (
    <nav aria-label={t('Vues')} className="flex flex-col items-stretch gap-1 border-r border-rule bg-panel px-1 py-2 max-desk:row-start-3 max-desk:h-(--foot) max-desk:flex-row max-desk:gap-0 max-desk:border-t max-desk:border-r-0 max-desk:py-0 max-desk:pb-[env(safe-area-inset-bottom,0px)]">
      <div role="radiogroup" aria-label={t('Vue')} className="contents">
        {FRONTS.map(({ value, label, icon: drawn }) => (
          <button key={value} type="button" role="radio" aria-checked={front === value} onClick={() => onFront(value)} className={`${item} ${look(front === value)} desk:hidden`}>
            {drawn}
            <span>{label}</span>
          </button>
        ))}
        {VIEWS.map((each) => {
          const selected = each.value === view && front === null;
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
              className={`${item} ${look(selected)} ${each.value === 'chart' ? '' : 'max-desk:hidden'}`}
            >
              {counted(each.icon, count)}
              <span aria-hidden="true">{each.label}</span>
            </button>
          );
        })}
        <button type="button" role="radio" aria-checked={front === 'hermes'} aria-label={`Hermes${asked}`} onClick={() => onFront('hermes')} className={`${item} ${look(front === 'hermes')} desk:hidden`}>
          {counted(
            <span className={hermes.pending ? 'text-hermes motion-safe:animate-pulse' : ''}>
              <Caduceus size={20} />
            </span>,
            hermes.unread,
          )}
          <span aria-hidden="true">Hermes</span>
        </button>
        <button type="button" role="radio" aria-checked={book} aria-label={`${t('Carnet')}${notes}`} onClick={() => onView(unread > 0 ? 'journal' : 'trades')} className={`${item} ${look(book)} desk:hidden`}>
          {counted(VIEWS.find(({ value }) => value === 'journal')!.icon, unread)}
          <span aria-hidden="true">{t('Carnet')}</span>
        </button>
      </div>
    </nav>
  );
}

// On a phone, the views its foot has no room for, each by its name, behind the gear.
export function MoreViews({ view, onView }: Pick<Props, 'view' | 'onView'>) {
  return (
    <Menu
      id={MORE_MENU}
      label={t('Règles et réglages')}
      className={`touch flex items-center justify-center rounded-control px-2 ${look(MORE.includes(view))}`}
      button={<GearIcon size={20} />}
    >
      {MORE.map((each) => (
        <button key={each} type="button" popoverTarget={MORE_MENU} popoverTargetAction="hide" onClick={() => onView(each)} className={`${toolRow} ${each === view ? 'text-set' : ''}`}>
          {VIEWS.find(({ value }) => value === each)?.icon ?? <GearIcon size={20} />}
          {VIEWS.find(({ value }) => value === each)?.label ?? t('Réglages')}
        </button>
      ))}
    </Menu>
  );
}
