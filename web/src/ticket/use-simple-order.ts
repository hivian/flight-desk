import { useMemo, useState } from 'react';
import { actionOf, closesPosition } from '../../../shared/orders.ts';
import { snapToTick, type TickRule } from '../../../shared/risk.ts';
import type { OrderType, Side } from '../../../shared/schemas.ts';
import { legPreview, orderPreview, type OrderPreview } from '../chart/account-lines.ts';
import type { AttachedLegs } from './SimpleOrder.tsx';

const NO_LEGS: AttachedLegs = { stop: null, target: null };
const NO_PREVIEWS: readonly OrderPreview[] = [];

// A value kept for one stock: another stock reads the fallback.
type ForSymbol<T> = { symbol: string } & T;
const forSymbol = <T>(kept: ForSymbol<T> | null, symbol: string): T | null => (kept?.symbol === symbol ? kept : null);

type Input = {
  symbol: string;
  // The last price, snapped to the tick: where the order's price starts.
  lastPrice: number | null;
  tickOf: TickRule;
  // The shares held of the stock: an order against them closes, the others open.
  held: number;
  // The previews show while the order's window is open on the order alone, not on the trade with its tool.
  previewing: boolean;
};

// The order alone being written: its side, its type, its price typed or dragged, its stop and target ticked, each for
// the stock on screen; and the dashed lines the chart draws of it.
export function useSimpleOrder({ symbol, lastPrice, tickOf, held, previewing }: Input) {
  const [side, setSide] = useState<Side>('LONG');
  const [typedType, setOrderType] = useState<OrderType | null>(null);
  // At the market until the trader picks another.
  const orderType: OrderType = typedType ?? 'MKT';
  const [kept, setKept] = useState<ForSymbol<{ price: number }> | null>(null);
  const [keptLegs, setKeptLegs] = useState<ForSymbol<AttachedLegs> | null>(null);
  const price = forSymbol(kept, symbol)?.price ?? (lastPrice === null ? null : snapToTick(lastPrice, tickOf));
  const legs = forSymbol(keptLegs, symbol) ?? NO_LEGS;
  // At the market, no price to show nor drag; the legs only on an order that opens. One array for one set of values:
  // the chart redraws its lines on a new one.
  const previews: readonly OrderPreview[] = useMemo(() => {
    if (!previewing) return NO_PREVIEWS;
    const opens = !closesPosition(held, actionOf(side));
    return [
      ...(orderType !== 'MKT' && price !== null ? [orderPreview({ side, orderType, price, held })] : []),
      ...(opens && legs.stop !== null ? [legPreview('stop', legs.stop)] : []),
      ...(opens && legs.target !== null ? [legPreview('target', legs.target)] : []),
    ];
  }, [previewing, held, side, orderType, price, legs]);
  return {
    side,
    setSide,
    orderType,
    setOrderType,
    price,
    // For the stock on screen, or a named one about to be.
    setPrice: (next: number, forSymbol = symbol) => setKept({ symbol: forSymbol, price: next }),
    legs,
    setLeg: (leg: keyof AttachedLegs, next: number | null) => setKeptLegs((kept) => ({ ...(forSymbol(kept, symbol) ?? NO_LEGS), symbol, [leg]: next })),
    // A new order: nothing left of the one before.
    renew: () => {
      setOrderType(null);
      setKept(null);
      setKeptLegs(null);
    },
    previews,
  };
}
