import { formatQuote } from '../../../shared/format.ts';
import type { BrokerAccount, OpenPosition, WorkingOrder } from '../../../shared/schemas.ts';
import { t } from '../../../shared/text.ts';

// What the desk refuses to do to an order already at the broker, whatever the trader types or drags: set a level the
// market would trigger at once. A stop moved away past the trade limit goes: the limits only warn. A cancel is never refused.

const price = formatQuote;

const openPosition = ({ positions }: Pick<BrokerAccount, 'positions'>, symbol: string): OpenPosition | undefined =>
  positions.find((p) => p.symbol === symbol && p.qty !== 0);
// Right after a connection to IBKR the positions are not read yet: no order is cancelled or moved on an empty list.
export const POSITIONS_UNKNOWN = 'Positions not read yet since the connection to IBKR: try again in a few seconds.';
type Guarded = Pick<BrokerAccount, 'positions' | 'orders' | 'positionsKnown'>;

// A new price for one leg: the bracket keeps its stop on the losing side and its target on the winning one, a filled
// position's stop and target stay beyond the market. `last`: the stock's market price now, null when unknown.
export function priceChangeRefusal(account: Guarded, order: WorkingOrder, next: number, last: number | null): string | null {
  if (account.positionsKnown === false) return POSITIONS_UNKNOWN;
  if (order.price === null) return 'A market order has no price to move: cancel it to place another.';
  const siblings = order.bracket === null ? [order] : account.orders.filter((o) => o.bracket === order.bracket);
  // A level unknown (an entry at the market) is no level to keep the others from.
  const levelOf = (role: WorkingOrder['role'], at: (o: WorkingOrder) => number | null) => {
    const leg = role === order.role ? order : siblings.find((o) => o.role === role);
    return leg === undefined ? undefined : ((leg === order ? at(leg) : leg.price) ?? undefined);
  };
  const after = (role: WorkingOrder['role']) => levelOf(role, () => next);
  const long = order.role === 'entry' ? order.action === 'BUY' : order.action === 'SELL';
  const sign = long ? 1 : -1;
  const position = openPosition(account, order.symbol);
  const pending = siblings.some((o) => o.role === 'entry');

  const stop = after('stop');
  const target = after('target');
  const entry = after('entry');
  if (stop !== undefined && target !== undefined && sign * (target - stop) <= 0) {
    return long ? 'The stop must stay under the target.' : 'The stop must stay above the target.';
  }
  if (pending && entry !== undefined) {
    if (stop !== undefined && sign * (entry - stop) <= 0) return long ? 'The stop must stay below the entry.' : 'The stop must stay above the entry.';
    if (target !== undefined && sign * (target - entry) <= 0) return long ? 'The target must stay above the entry.' : 'The target must stay below the entry.';
  }
  // Once shares are held, even while the entry still fills, a stop or target past the market would execute at once.
  // ponytail: without a market price (none sent yet) the move goes, as tightening a stop must never wait for one.
  const market = position?.marketPrice;
  if (position && market !== undefined && Number.isFinite(market)) {
    if (order.role === 'stop' && sign * (next - market) >= 0) return t('This stop would trigger at once: the price is at {price}.', { price: price(market) });
    if (order.role === 'target' && sign * (next - market) <= 0) return t('This target would fill at once: the price is at {price}.', { price: price(market) });
  }

  if (order.role === 'entry' && order.orderType === 'STP' && last !== null && sign * (next - last) <= 0) {
    return t('This stop entry would go to market at once: the price is at {price}.', { price: price(last) });
  }

  return null;
}
