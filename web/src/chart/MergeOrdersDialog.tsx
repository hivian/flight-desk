import { t } from '../../../shared/i18n.ts';
import { LEVEL_COPY, MODE_COPY } from '../../../shared/copy.ts';
import type { TickRule } from '../../../shared/risk.ts';
import { accountChoice, type Account, type WorkingOrder } from '../../../shared/schemas.ts';
import { formatCount, formatPrice } from '../format.ts';
import { Dialog } from '../ui.tsx';

export type Merge = { from: WorkingOrder; into: WorkingOrder };

type Props = {
  merge: Merge | null;
  account: Account | null;
  tickOf: TickRule;
  onConfirm: (merge: Merge) => void;
  onClose: () => void;
};

// A desk stop (or target) dropped on another of the same stock: asked once before they become one, at the price of the
// one dropped on. Its own target smaller than the whole would cancel it at IBKR once filled, the OCA way: said here.
export function MergeOrdersDialog({ merge, account, tickOf, onConfirm, onClose }: Props) {
  return (
    <Dialog open={merge !== null} label={t('Fusionner les ordres')} onClose={onClose} className="mt-[20vh] w-[min(440px,calc(100vw-32px))]">
      {merge && <Ask merge={merge} account={account} tickOf={tickOf} onConfirm={onConfirm} onClose={onClose} />}
    </Dialog>
  );
}

function Ask({ merge, account, tickOf, onConfirm, onClose }: Omit<Props, 'merge'> & { merge: Merge }) {
  const { from, into } = merge;
  const qty = from.qty + into.qty;
  const word = LEVEL_COPY[into.role].label;
  const price = into.price === null ? 'au marché' : `à ${formatPrice(into.price, tickOf)}`;
  // Cancelled at IBKR, the dropped one takes its other leg with it: their OCA group goes together.
  const alongside = from.bracket === null ? [] : (account?.orders ?? []).filter((o) => o.bracket === from.bracket && o.id !== from.id && o.role !== 'entry');
  const shrinking = (account?.orders ?? []).filter((o) => into.bracket !== null && o.bracket === into.bracket && o.id !== into.id && o.role !== into.role && o.qty < qty);
  return (
    <div className="grid gap-4 p-4">
      <h2 className="font-bold">
        Fusionner en un {word.toLowerCase()} de {formatCount(qty)} ?
      </h2>
      <p className="text-ink-2">
        {word} {into.symbol} de {formatCount(from.qty)} + {word.toLowerCase()} de {formatCount(into.qty)} : un seul ordre de {formatCount(qty)} actions {price}.
        {account ? ` ${MODE_COPY[accountChoice(account)].account}.` : ''} Celui de {formatCount(from.qty)} est annulé chez IBKR.
      </p>
      {alongside.map((o) => (
        <p key={o.id} className="text-2xs text-warning">
          {LEVEL_COPY[o.role].subject} lié à celui de {formatCount(from.qty)} est annulé avec lui chez IBKR.
        </p>
      ))}
      {shrinking.map((o) => (
        <p key={o.id} role="alert" className="text-2xs text-warning">
          {LEVEL_COPY[o.role].subject} lié de {formatCount(o.qty)}, exécuté, annulera cet ordre chez IBKR : le reste de la position n'aura plus de {word.toLowerCase()}.
        </p>
      ))}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onClose} className="btn btn-secondary">
          {t('Annuler')}
        </button>
        <button
          type="button"
          onClick={() => {
            onConfirm(merge);
            onClose();
          }}
          className="btn btn-primary"
        >
          {t('Fusionner')}
        </button>
      </div>
    </div>
  );
}
