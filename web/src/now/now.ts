import { activeExits, fxRate, positionPnl } from '../../../shared/risk.ts';
import type { Account, LimitConfig, OpenPosition, Quote, WorkingOrder } from '../../../shared/schemas.ts';

// What « Maintenant » reads in the account at the last prices. A figure that cannot be known is NaN, shown as missing.

export type Held = {
  position: OpenPosition;
  // The last quote, else the broker's own price: the one of the chart's position line and of the trades' page.
  price: number;
  // Against its cost, in the account's currency.
  pnl: number;
  // The levels that work now, the first the price would reach ahead.
  stops: number[];
  targets: number[];
  // The shares no stop covers.
  bare: number;
  // What the shares covered would still lose from the price down to their stops, in the account's currency.
  atStops: number;
};

type Prices = Readonly<Record<string, Pick<Quote, 'last'>>>;

export function heldNow({ positions, orders, fxToBase }: Pick<Account, 'positions' | 'orders' | 'fxToBase'>, quotes: Prices): Held[] {
  return positions.filter((p) => p.qty !== 0).map((position) => {
    const sign = Math.sign(position.qty);
    const price = quotes[position.symbol]?.last ?? position.marketPrice;
    const exits = (role: 'stop' | 'target') =>
      activeExits(orders, role)
        .filter((o): o is WorkingOrder & { price: number } => o.symbol === position.symbol && o.action === (sign > 0 ? 'SELL' : 'BUY') && o.price !== null)
        .toSorted((a, b) => sign * (role === 'stop' ? b.price - a.price : a.price - b.price));
    const stops = exits('stop');
    // Stops for more shares than held: the farthest count first, the most there is to lose.
    let bare = Math.abs(position.qty);
    let atStops = 0;
    for (const stop of stops.toReversed()) {
      const qty = Math.min(bare, stop.qty);
      bare -= qty;
      atStops += qty * Math.max(0, sign * (price - stop.price));
    }
    return {
      position,
      price,
      pnl: positionPnl(position, price, fxToBase).amount,
      stops: stops.map((o) => o.price),
      targets: exits('target').map((o) => o.price),
      bare,
      atStops: atStops * fxRate(fxToBase, position.currency),
    };
  });
}

// The day's loss against the trader's limit, counted as the ticket counts it (`checks`): the stops still working take
// nothing from what is left, they are said beside it.
export function dayRoom({ nav, dayPnl }: Pick<Account, 'nav' | 'dayPnl'>, { limits }: Pick<LimitConfig, 'limits'>) {
  const limit = (nav * limits.DAY_LOSS_PCT) / 100;
  const used = Math.max(0, -dayPnl);
  return { limit, used, left: limit - used };
}

// A level this close to the price, in % of it, is one to look at.
// ponytail: the same for every stock; a share of its daily range if a calm one and a wild one ask for their own.
const NEAR_PCT = 1;
export type Near = { role: 'stop' | 'target'; level: number; pct: number };
// The level of a position its price is about to reach, or already past (a stop waiting for the open): pct is then 0 or
// less. The stop first: it is the one that costs.
export function nearLevel({ position, price, stops, targets }: Held): Near | null {
  const sign = Math.sign(position.qty);
  const near = (role: Near['role'], level: number | undefined): Near | null => {
    if (level === undefined) return null;
    const pct = ((role === 'stop' ? sign : -sign) * (price - level) * 100) / price;
    return pct <= NEAR_PCT ? { role, level, pct } : null;
  };
  return near('stop', stops[0]) ?? near('target', targets[0]);
}
