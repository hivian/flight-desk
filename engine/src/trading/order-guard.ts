import { formatQuote } from '../../../shared/format.ts';
import type { BrokerAccount, OpenPosition, WorkingOrder } from '../../../shared/schemas.ts';
import { msg, t } from '../../../shared/i18n.ts';

// What the desk refuses to do to an order already at the broker, whatever the trader types or drags: set a level the
// market would trigger at once. A stop moved away past the trade limit goes: the limits only warn. A cancel is never refused.

const price = formatQuote;

const openPosition = ({ positions }: Pick<BrokerAccount, 'positions'>, symbol: string): OpenPosition | undefined =>
  positions.find((p) => p.symbol === symbol && p.qty !== 0);
// Right after a connection to IBKR the positions are not read yet: no order is cancelled or moved on an empty list.
export const POSITIONS_UNKNOWN = msg('Positions pas encore relues depuis la connexion à IBKR : réessaie dans quelques secondes.');
type Guarded = Pick<BrokerAccount, 'positions' | 'orders' | 'positionsKnown'>;

// A new price for one leg: the bracket keeps its stop on the losing side and its target on the winning one, a filled
// position's stop and target stay beyond the market. `last`: the stock's market price now, null when unknown.
export function priceChangeRefusal(account: Guarded, order: WorkingOrder, next: number, last: number | null): string | null {
  if (account.positionsKnown === false) return t(POSITIONS_UNKNOWN);
  if (order.price === null) return t("Un ordre au marché n'a pas de prix à déplacer : annule-le pour en passer un autre.");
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
    return long ? t("Le stop doit rester sous l'objectif.") : t("Le stop doit rester au-dessus de l'objectif.");
  }
  if (pending && entry !== undefined) {
    if (stop !== undefined && sign * (entry - stop) <= 0) return long ? t("Le stop doit rester sous l'entrée.") : t("Le stop doit rester au-dessus de l'entrée.");
    if (target !== undefined && sign * (target - entry) <= 0) return long ? t("L'objectif doit rester au-dessus de l'entrée.") : t("L'objectif doit rester sous l'entrée.");
  }
  // Once shares are held, even while the entry still fills, a stop or target past the market would execute at once.
  // ponytail: without a market price (none sent yet) the move goes, as tightening a stop must never wait for one.
  const market = position?.marketPrice;
  if (position && market !== undefined && Number.isFinite(market)) {
    if (order.role === 'stop' && sign * (next - market) >= 0) return t('Ce stop se déclencherait tout de suite : le cours est à {price}.', { price: price(market) });
    if (order.role === 'target' && sign * (next - market) <= 0) return t("Cet objectif s'exécuterait tout de suite : le cours est à {price}.", { price: price(market) });
  }

  if (order.role === 'entry' && order.orderType === 'STP' && last !== null && sign * (next - last) <= 0) {
    return t('Cette entrée stop partirait tout de suite au marché : le cours est à {price}.', { price: price(last) });
  }

  return null;
}
