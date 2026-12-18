import { useState } from 'react';
import type { Drawing, DrawingSet, DrawingDash } from '../../../shared/schemas.ts';
import type { TickRule } from '../../../shared/risk.ts';
import { formatPrice } from '../format.ts';
import { DATE_TIME } from '../format.ts';
import { Dialog, NameDialog, Section, toolClass } from '../ui.tsx';
import { DashButton } from './DashButton.tsx';
import { toolLabel } from './ToolRail.tsx';
import { locale, t } from '../../../shared/i18n.ts';

type Props = {
  hidden: boolean;
  symbol: string;
  tickOf: TickRule;
  lastPrice: number | null;
  drawings: readonly Drawing[];
  // The drawings Hermes made, by id: said so in the tree.
  hermesIds: ReadonlySet<string>;
  onHide: (id: string, hidden: boolean) => void;
  onLock: (id: string, locked: boolean) => void;
  // Its line plain, dashed or dotted.
  onDash: (id: string, dash: DrawingDash) => void;
  onRename: (id: string, name: string) => void;
  onRemove: (id: string) => void;
  onFocus: (id: string) => void;
  sets: readonly DrawingSet[] | null;
  setsError: string | null;
  onSaveSet: (name: string) => Promise<unknown>;
  onApplySet: (set: DrawingSet, scale: number) => Promise<unknown>;
  onRemoveSet: (set: DrawingSet) => Promise<unknown>;
};

// The text a drawing carries: its own note, or the text of its look (a line's, a rectangle's label).
const textOf = (drawing: Drawing): string | null => drawing.text || (drawing.style && 'text' in drawing.style && drawing.style.text) || null;
// What the row says of where the drawing lies: its first price, and its last when it has several.
const pricesOf = (drawing: Drawing, tickOf: TickRule): string => {
  if (drawing.pane) return drawing.pane.replace(/^pane_/, '').toUpperCase();
  const first = drawing.points[0]!.value;
  const last = drawing.points.at(-1)!.value;
  return drawing.points.length > 1 && last !== first ? `${formatPrice(first, tickOf)} → ${formatPrice(last, tickOf)}` : formatPrice(first, tickOf);
};

const Icon = ({ d }: { d: string }) => (
  <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={d} />
  </svg>
);
const ICON = {
  eye: 'M1.5 8s2.5-4.5 6.5-4.5S14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8zM8 10a2 2 0 100-4 2 2 0 000 4z',
  eyeOff: 'M2 2l12 12M6.3 6.4A2 2 0 009.6 9.7M4.6 4.7C2.6 6 1.5 8 1.5 8s2.5 4.5 6.5 4.5c1.3 0 2.4-.4 3.4-1M7 3.6c.3 0 .7-.1 1-.1 4 0 6.5 4.5 6.5 4.5s-.6 1.1-1.7 2.3',
  lock: 'M4 7V5a4 4 0 018 0v2M3.5 7h9v7h-9z',
  unlock: 'M4 7V5a4 4 0 017.5-2M3.5 7h9v7h-9z',
  pencil: 'M11.5 2.5l2 2L5 13H3v-2zM10 4l2 2',
  trash: 'M3 4.5h10M6.5 4.5v-2h3v2M4.5 4.5l.6 9h5.8l.6-9M6.8 7v4.5M9.2 7v4.5',
};

// The object tree, as TradingView's: every drawing of the stock on screen, hidden, locked, named or taken off one by
// one, and brought into view; below, the trader's sets of drawings, saved under a name and applied again on a stock.
export function ObjectsPanel(props: Props) {
  const { hidden, symbol, tickOf, lastPrice, drawings, hermesIds, sets } = props;
  const [renaming, setRenaming] = useState<Drawing | null>(null);
  const [saving, setSaving] = useState(false);
  const [applying, setApplying] = useState<DrawingSet | null>(null);
  const apply = (set: DrawingSet, scale: number) => {
    setApplying(null);
    return props.onApplySet(set, scale);
  };
  // On the stock the set came from, the prices are as they were; on another, the trader picks: as they were, or scaled
  // by the two stocks' last prices.
  const askScale = (set: DrawingSet) => (set.symbol !== symbol && set.lastPrice && lastPrice ? setApplying(set) : void apply(set, 1));
  const ratio = applying?.lastPrice && lastPrice ? lastPrice / applying.lastPrice : 1;
  // The sets of this stock alone: a set saved on another one stays with it.
  const own = sets?.filter((set) => set.symbol === symbol) ?? null;
  return (
    <div className={hidden ? 'hidden' : 'flex min-h-0 flex-1 flex-col overflow-y-auto'}>
      <Section title={t('Tracés sur {symbol}', { symbol })} aside={<span className="text-2xs text-muted">{t('{count} tracé', { count: drawings.length })}</span>}>
        {drawings.length === 0 ? (
          <p className="text-2xs text-muted">{t('Aucun tracé sur ce graphique.')}</p>
        ) : (
          <ul className="grid gap-1">
            {drawings.map((drawing) => {
              const label = drawing.name ?? textOf(drawing) ?? toolLabel(drawing.tool);
              return (
                <li key={drawing.id} className={`flex items-center gap-1 rounded-control px-1 ${drawing.hidden ? 'text-muted' : 'text-ink'}`}>
                  <button type="button" onClick={() => props.onFocus(drawing.id)} title={t('Voir sur le graphique')} className="min-w-0 flex-1 py-1 text-left">
                    <span className="block truncate">{label}</span>
                    <span className="block truncate text-2xs text-muted">
                      {label === toolLabel(drawing.tool) ? '' : `${toolLabel(drawing.tool)} · `}
                      {pricesOf(drawing, tickOf)}
                      {hermesIds.has(drawing.id) ? ' · Hermes' : ''}
                    </span>
                  </button>
                  <button type="button" onClick={() => props.onHide(drawing.id, !drawing.hidden)} aria-label={drawing.hidden ? t('Afficher') : t('Masquer')} title={drawing.hidden ? t('Afficher') : t('Masquer')} className={toolClass}>
                    <Icon d={drawing.hidden ? ICON.eyeOff : ICON.eye} />
                  </button>
                  <button type="button" onClick={() => props.onLock(drawing.id, !drawing.locked)} aria-label={drawing.locked ? t('Déverrouiller') : t('Verrouiller')} title={drawing.locked ? t('Déverrouiller') : t('Verrouiller')} className={toolClass}>
                    <Icon d={drawing.locked ? ICON.lock : ICON.unlock} />
                  </button>
                  <DashButton dash={drawing.dash ?? 'solid'} onChange={(dash) => props.onDash(drawing.id, dash)} />
                  <button type="button" onClick={() => setRenaming(drawing)} aria-label={t('Renommer')} title={t('Renommer')} className={toolClass}>
                    <Icon d={ICON.pencil} />
                  </button>
                  <button type="button" onClick={() => props.onRemove(drawing.id)} aria-label={t('Supprimer')} title={t('Supprimer')} className={toolClass}>
                    <Icon d={ICON.trash} />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </Section>
      <Section
        title={t('Jeux de tracés')}
        aside={
          <button type="button" onClick={() => setSaving(true)} disabled={drawings.length === 0} className="btn btn-secondary btn-sm">
            {t('Enregistrer ceux de {symbol}…', { symbol })}
          </button>
        }
      >
        {props.setsError && <p className="text-2xs text-critical-ink">{props.setsError}</p>}
        {own && own.length === 0 && <p className="text-2xs text-muted">{t('Aucun jeu enregistré.')}</p>}
        {own && own.length > 0 && (
          <ul className="grid gap-1">
            {own.map((set) => (
              <li key={set.id} className="flex items-center gap-1 rounded-control px-1">
                <span className="min-w-0 flex-1 py-1">
                  <span className="block truncate text-ink">{set.name}</span>
                  <span className="block truncate text-2xs text-muted">
                    {set.symbol} · {t('{count} tracé', { count: set.count })} · {DATE_TIME.format(set.savedAt)}
                  </span>
                </span>
                <button type="button" onClick={() => askScale(set)} className="btn btn-secondary btn-sm">
                  {t('Appliquer')}
                </button>
                <button type="button" onClick={() => void props.onRemoveSet(set)} aria-label={t('Supprimer')} title={t('Supprimer')} className={toolClass}>
                  <Icon d={ICON.trash} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </Section>
      <NameDialog
        open={renaming !== null}
        title={t('Renommer le tracé')}
        initial={renaming?.name ?? ''}
        placeholder={renaming ? toolLabel(renaming.tool) : ''}
        submit={t('Renommer')}
        onClose={() => setRenaming(null)}
        onSave={async (name) => {
          if (renaming) props.onRename(renaming.id, name);
          setRenaming(null);
        }}
      />
      <NameDialog
        open={saving}
        title={t('Enregistrer les tracés de {symbol}', { symbol })}
        initial=""
        placeholder={t('Nom du jeu')}
        submit={t('Enregistrer')}
        existing={sets?.map((set) => set.name) ?? []}
        onClose={() => setSaving(false)}
        onSave={async (name) => {
          await props.onSaveSet(name);
          setSaving(false);
        }}
      />
      <Dialog open={applying !== null} label={t('Appliquer sur {symbol}', { symbol })} onClose={() => setApplying(null)} className="mt-[20vh] w-[min(380px,calc(100vw-32px))]">
        {applying && (
          <div className="grid gap-3 p-4">
            <h2 className="font-bold">{t('Appliquer « {name} » sur {symbol}', { name: applying.name, symbol })}</h2>
            <p className="text-2xs text-ink-2">{t('Le jeu vient de {from} : ses prix peuvent être gardés, ou mis à l’échelle du cours de {symbol}.', { from: applying.symbol, symbol })}</p>
            <button type="button" onClick={() => void apply(applying, 1)} className="btn btn-secondary">
              {t('Prix tels quels')}
            </button>
            <button type="button" onClick={() => void apply(applying, ratio)} className="btn btn-primary">
              {t('À l’échelle de {symbol} (×{ratio})', { symbol, ratio: new Intl.NumberFormat(locale(), { maximumFractionDigits: 3 }).format(ratio) })}
            </button>
          </div>
        )}
      </Dialog>
    </div>
  );
}
