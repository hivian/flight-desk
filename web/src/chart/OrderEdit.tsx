import { useState } from 'react';
import { API } from '../../../shared/api.ts';
import { atBroker, LEVEL_COPY, ORDER_TYPE_COPY, TIF_COPY, TRAILING_STOP } from '../../../shared/copy.ts';
import { t } from '../../../shared/i18n.ts';
import { snapToTick, type TickRule } from '../../../shared/risk.ts';
import type { Account, WorkingOrder } from '../../../shared/schemas.ts';
import { errorText, patchJson } from '../api.ts';
import { formatCount, formatPrice, parseDecimal, trailText } from '../format.ts';
import { Dialog } from '../ui.tsx';

type Props = {
  order: WorkingOrder | null;
  account: Account | null;
  tickOf: TickRule;
  onDone: (outcome: { ok: boolean; text: string }) => void;
  onCancelOrder: (orderId: string) => void;
  onClose: () => void;
  // The stock has extended hours (a US listing): the window says whether the order fills outside regular hours.
  extendedHours?: boolean;
};

// A stop or a target of the desk, opened by a double click on its line: its price, and its quantity for part of the
// position, applied at the broker on its button, the price first; or the order cancelled.
export function OrderEdit({ order, account, tickOf, onDone, onCancelOrder, onClose, extendedHours = false }: Props) {
  return (
    <Dialog open={order !== null} label={t("Modifier l'ordre")} onClose={onClose} movable className="mt-[18vh] w-[min(400px,calc(100vw-32px))]">
      {order && <OrderForm key={order.id} order={order} account={account} tickOf={tickOf} onDone={onDone} onCancelOrder={onCancelOrder} onClose={onClose} extendedHours={extendedHours} />}
    </Dialog>
  );
}

function OrderForm({ order, account, tickOf, onDone, onCancelOrder, onClose, extendedHours }: Omit<Props, 'order'> & { order: WorkingOrder }) {
  const [priceText, setPriceText] = useState(order.price === null ? '' : formatPrice(order.price, tickOf));
  const [qtyText, setQtyText] = useState(formatCount(order.qty));
  const [busy, setBusy] = useState(false);
  // IBKR sets « outside regular hours » when an order is placed and ignores it on a change (checked on the paper
  // account): the dialog says the state and how to get the other one, it does not offer a switch IBKR would drop.
  const sessionNote =
    order.outsideRth
      ? null
      : order.orderType === 'LMT' || order.orderType === 'STPLMT'
        ? t('IBKR ne change pas cet attribut sur un ordre en cours : pour l’exécuter hors séance, supprime-le et repose-le depuis l’ordre simple, case Hors séance cochée.')
        : order.orderType === 'STP'
          ? t('Un stop simple déclenché hors séance devient un ordre au marché, qu’IBKR garde jusqu’à l’ouverture : il ne protège pas hors séance. Pour un stop hors séance, repose-le en stop limite (ordre simple, case Hors séance).')
          : null;
  const typed = parseDecimal(priceText);
  const price = typed === null ? null : snapToTick(typed, tickOf);
  const qtyTyped = parseDecimal(qtyText);
  const qty = qtyTyped !== null && Number.isInteger(qtyTyped) ? qtyTyped : null;
  const held = Math.abs(account?.positions.find((p) => p.symbol === order.symbol)?.qty ?? 0);
  const word = LEVEL_COPY[order.role].label;
  // What a part of the position leaves: IBKR cancels the stop of a target filled in full.
  const warning =
    qty !== null && held > 0 && qty < held
      ? order.role === 'target'
        ? t('Exécuté en entier, cet objectif annulera son stop {where} : {count} actions resteront sans stop.', { where: atBroker(account?.simulated), count: formatCount(held - qty) })
        : t('Ce stop ne protégera que {qty} des {held} actions.', { qty: formatCount(qty), held: formatCount(held) })
      : null;
  const changes = [
    ...(price !== null && price !== order.price ? [{ price }] : []),
    ...(qty !== null && qty !== order.qty ? [{ qty }] : []),
  ];

  async function apply() {
    setBusy(true);
    try {
      for (const change of changes) await patchJson(`${API.orders}/${encodeURIComponent(order.id)}`, change);
      onDone({ ok: true, text: t('{order} de {symbol} modifié {where}.', { order: word, symbol: order.symbol, where: atBroker(account?.simulated) }) });
      onClose();
    } catch (failure) {
      onDone({ ok: false, text: errorText(failure) });
      setBusy(false);
    }
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void apply();
      }}
      className="grid gap-4 p-4"
    >
      <h2 className="font-bold">
        {word} {order.symbol}
      </h2>
      <div className="grid gap-1.5">
        <label className="grid grid-cols-[80px_minmax(0,1fr)] items-center gap-2">
          <span className="text-ink-2">{t('Prix')}</span>
          <input inputMode="decimal" value={priceText} onChange={(event) => setPriceText(event.target.value)} className="field px-2 py-1 text-right tabular-nums" />
        </label>
        <label className="grid grid-cols-[80px_minmax(0,1fr)] items-center gap-2">
          <span className="text-ink-2">{t('Actions')}</span>
          <input inputMode="numeric" value={qtyText} onChange={(event) => setQtyText(event.target.value)} className="field px-2 py-1 text-right tabular-nums" />
        </label>
        {held > 0 && <p className="text-2xs text-muted">{t('Position : {count} action.', { count: held })}</p>}
      </div>
      <div className="grid gap-1.5 border-t border-rule pt-3">
        <p className="text-2xs text-ink-2">
          {order.trail ? t('{type}, à {distance} du cours', { type: t(TRAILING_STOP), distance: trailText(order.trail, tickOf) }) : order.orderType ? ORDER_TYPE_COPY[order.orderType].label : t('Type inconnu')}
          {order.tif && ` · ${TIF_COPY[order.tif].label}`}
          {order.orderType === 'STPLMT' && order.limitPrice != null && ` · ${t('limite {limit}', { limit: formatPrice(order.limitPrice, tickOf) })}`}
          {extendedHours && ` · ${order.outsideRth ? t('exécutable aussi hors séance') : t('en séance seulement (9 h 30 – 16 h New York)')}`}
        </p>
{extendedHours && sessionNote && <p className="text-2xs text-muted">{sessionNote}</p>}
      </div>
      {warning && <p className="text-2xs text-warning">{warning}</p>}
      <div className="flex justify-end gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            onCancelOrder(order.id);
            onClose();
          }}
          className="btn btn-danger mr-auto"
        >
          {t("Supprimer l'ordre")}
        </button>
        <button type="button" onClick={onClose} className="btn btn-secondary">
          {t('Annuler')}
        </button>
        <button type="submit" disabled={busy || changes.length === 0 || price === null || qty === null} className="btn btn-primary">
          {busy ? t('Envoi…') : account?.simulated ? t('Appliquer') : t('Appliquer chez IBKR')}
        </button>
      </div>
    </form>
  );
}
