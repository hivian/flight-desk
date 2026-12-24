import { atBroker, LEVEL_COPY, MODE_COPY } from '../../../shared/copy.ts';
import type { TickRule } from '../../../shared/risk.ts';
import { closesPosition } from '../../../shared/orders.ts';
import { accountChoice, type Account, type WorkingOrder } from '../../../shared/schemas.ts';
import { formatCount, formatPrice } from '../format.ts';
import { Dialog } from '../ui.tsx';
import { t } from '../../../shared/text.ts';

type Props = {
  order: WorkingOrder | null;
  account: Account | null;
  tickOf: TickRule;
  onConfirm: (order: WorkingOrder) => void;
  onClose: () => void;
};

// The last look before an order is cancelled at IBKR, from the chart or the order's window: which order, on which
// account, and the shares a stop gone leaves without one. The desk refuses no cancel; it asks once.
export function CancelOrderDialog({ order, account, tickOf, onConfirm, onClose }: Props) {
  return (
    <Dialog open={order !== null} label="Cancel order" onClose={onClose} className="mt-[20vh] w-[min(420px,calc(100vw-32px))]">
      {order && <Ask order={order} account={account} tickOf={tickOf} onConfirm={onConfirm} onClose={onClose} />}
    </Dialog>
  );
}

function Ask({ order, account, tickOf, onConfirm, onClose }: Omit<Props, 'order'> & { order: WorkingOrder }) {
  const held = account?.positions.find((p) => p.symbol === order.symbol)?.qty ?? 0;
  // A stop on the side that closes the position: the shares the other stops leave uncovered once it is gone.
  const closes = closesPosition(held, order.action);
  // A stop or a target of a bracket takes its other leg with it: IBKR cancels their OCA group together.
  const alongside = order.role === 'entry' || order.bracket === null ? [] : (account?.orders ?? []).filter((o) => o.bracket === order.bracket && o.id !== order.id && o.role !== 'entry');
  const coveredByOthers = (account?.orders ?? [])
    .filter((o) => o.id !== order.id && !alongside.includes(o) && o.symbol === order.symbol && o.role === 'stop' && o.action === order.action)
    .reduce((sum, o) => sum + o.qty, 0);
  const stopGoes = order.role === 'stop' || alongside.some((o) => o.role === 'stop');
  const exposed = stopGoes && closes ? Math.max(0, Math.abs(held) - coveredByOthers) : 0;
  const where = account ? ` ${MODE_COPY[accountChoice(account)].account}.` : '';
  return (
    <div className="grid gap-4 p-4">
      <h2 className="font-bold">
        {t('Cancel {level} on {symbol}?', { level: LEVEL_COPY[order.role].object, symbol: order.symbol })}
      </h2>
      <p className="text-ink-2">
        {order.price === null
          ? t('{level} of {qty} shares at market.', { level: LEVEL_COPY[order.role].label, qty: formatCount(order.qty) })
          : t('{level} of {qty} shares at {price}.', { level: LEVEL_COPY[order.role].label, qty: formatCount(order.qty), price: formatPrice(order.price, tickOf) })}
        {where} {t('Cancelling {where} is final.', { where: atBroker(account?.simulated) })}
      </p>
      {order.role === 'entry' && order.bracket !== null && <p className="text-2xs text-ink-2">Its stop and target are cancelled too.</p>}
      {alongside.map((o) => (
        <p key={o.id} className="text-2xs text-warning">
          {t('{level} of {qty} linked to it is cancelled too: {broker} cancels both together.', { level: LEVEL_COPY[o.role].subject, qty: formatCount(o.qty), broker: account?.simulated ? 'the Simulation' : 'IBKR' })}
        </p>
      ))}
      {exposed > 0 && (
        <p role="alert" className="text-2xs text-warning">
          {t('{count} {symbol} shares will be left without a stop.', { count: exposed, symbol: order.symbol })}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onClose} className="btn btn-secondary">
          Keep
        </button>
        <button
          type="button"
          onClick={() => {
            onConfirm(order);
            onClose();
          }}
          className="btn btn-danger"
        >
          Cancel order
        </button>
      </div>
    </div>
  );
}
