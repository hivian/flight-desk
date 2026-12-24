import { t } from '../../../shared/text.ts';
import { atBroker, LEVEL_COPY, MODE_COPY } from '../../../shared/copy.ts';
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
    <Dialog open={merge !== null} label="Merge the orders" onClose={onClose} className="mt-[20vh] w-[min(440px,calc(100vw-32px))]">
      {merge && <Ask merge={merge} account={account} tickOf={tickOf} onConfirm={onConfirm} onClose={onClose} />}
    </Dialog>
  );
}

function Ask({ merge, account, tickOf, onConfirm, onClose }: Omit<Props, 'merge'> & { merge: Merge }) {
  const { from, into } = merge;
  const qty = from.qty + into.qty;
  const word = LEVEL_COPY[into.role].label;
  const price = into.price === null ? 'at market' : t('at {price}', { price: formatPrice(into.price, tickOf) });
  const where = atBroker(account?.simulated);
  // Cancelled at the broker, the dropped one takes its other leg with it: their OCA group goes together.
  const alongside = from.bracket === null ? [] : (account?.orders ?? []).filter((o) => o.bracket === from.bracket && o.id !== from.id && o.role !== 'entry');
  const shrinking = (account?.orders ?? []).filter((o) => into.bracket !== null && o.bracket === into.bracket && o.id !== into.id && o.role !== into.role && o.qty < qty);
  return (
    <div className="grid gap-4 p-4">
      <h2 className="font-bold">
        {t('Merge into one {order} of {qty}?', { order: word.toLowerCase(), qty: formatCount(qty) })}
      </h2>
      <p className="text-ink-2">
        {t('{order} {symbol}: the orders for {from} and {into} shares become one, for {qty} shares {price}.', { order: word, symbol: into.symbol, from: formatCount(from.qty), into: formatCount(into.qty), qty: formatCount(qty), price })}
        {account ? ` ${MODE_COPY[accountChoice(account)].account}.` : ''} {t('The one you moved ({qty}) is cancelled {where}.', { qty: formatCount(from.qty), where })}
      </p>
      {alongside.map((o) => (
        <p key={o.id} className="text-2xs text-warning">
          {t('{leg} tied to the order for {qty} shares is cancelled with it {where}.', { leg: LEVEL_COPY[o.role].subject, qty: formatCount(from.qty), where })}
        </p>
      ))}
      {shrinking.map((o) => (
        <p key={o.id} role="alert" className="text-2xs text-warning">
          {t('{leg} for {qty} shares, once filled, will cancel this order {where}: the rest of the position will have no {order} left.', { leg: LEVEL_COPY[o.role].subject, qty: formatCount(o.qty), where, order: word.toLowerCase() })}
        </p>
      ))}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onClose} className="btn btn-secondary">
          Cancel
        </button>
        <button
          type="button"
          onClick={() => {
            onConfirm(merge);
            onClose();
          }}
          className="btn btn-primary"
        >
          Merge
        </button>
      </div>
    </div>
  );
}
