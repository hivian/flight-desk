import { describe, expect, it } from 'vitest';
import type { OpenPosition, WorkingOrder } from '../../../shared/schemas.ts';
import { POSITIONS_UNKNOWN, priceChangeRefusal } from './order-guard.ts';

const leg = (id: string, role: WorkingOrder['role'], action: WorkingOrder['action'], price: number, qty = 100, bracket: string | null = 'B'): WorkingOrder => ({
  id,
  symbol: 'TTE',
  action,
  role,
  price,
  qty,
  ownedByDesk: true,
  bracket,
});
const held = (qty: number, avgCost = 100, marketPrice = 104): OpenPosition => ({ symbol: 'TTE', currency: 'EUR', qty, avgCost, marketPrice, tracked: true });

describe('moving a leg', () => {
  const filled = { positions: [held(100)], orders: [leg('S', 'stop', 'SELL', 99), leg('T', 'target', 'SELL', 110)] };
  const [stop, target] = filled.orders as [WorkingOrder, WorkingOrder];

  it('tightens a stop, up to above the entry once the price has run', () => {
    expect(priceChangeRefusal(filled, stop, 99.5, null)).toBeNull();
    expect(priceChangeRefusal(filled, stop, 101, null)).toBeNull();
  });

  it('moves a stop away, the trade limit past or not: the limits only warn', () => {
    expect(priceChangeRefusal(filled, stop, 9.9, null)).toBeNull();
  });

  it('refuses a stop or a target the market would trigger at once', () => {
    expect(priceChangeRefusal(filled, stop, 105, null)).toMatch(/se déclencherait tout de suite : le cours est à 104/);
    expect(priceChangeRefusal(filled, target, 103, null)).toMatch(/s'exécuterait tout de suite/);
  });

  describe('before the entry fills', () => {
    const waiting = { positions: [], orders: [leg('E', 'entry', 'BUY', 100), leg('S', 'stop', 'SELL', 99), leg('T', 'target', 'SELL', 110)] };
    const [entry, waitingStop, waitingTarget] = waiting.orders as [WorkingOrder, WorkingOrder, WorkingOrder];

    it('keeps the stop under the entry and the target above it', () => {
      expect(priceChangeRefusal(waiting, waitingStop, 100.5, null)).toMatch(/Le stop doit rester sous l'entrée/);
      expect(priceChangeRefusal(waiting, waitingTarget, 98, null)).toMatch(/Le stop doit rester sous l'objectif/);
      expect(priceChangeRefusal(waiting, entry, 111, null)).toMatch(/L'objectif doit rester au-dessus de l'entrée/);
    });
  });

  it('mirrors every rule for a short', () => {
    const short = { positions: [held(-100, 100, 96)], orders: [leg('S', 'stop', 'BUY', 101), leg('T', 'target', 'BUY', 90)] };
    const [shortStop, shortTarget] = short.orders as [WorkingOrder, WorkingOrder];
    expect(priceChangeRefusal(short, shortStop, 100.5, null)).toBeNull();
    expect(priceChangeRefusal(short, shortStop, 95, null)).toMatch(/se déclencherait tout de suite/);
    expect(priceChangeRefusal(short, shortTarget, 97, null)).toMatch(/s'exécuterait tout de suite/);
  });

  it('moves nothing while the positions are not read yet, nor an entry at the market', () => {
    expect(priceChangeRefusal({ ...filled, positionsKnown: false }, stop, 99.5, null)).toBe(POSITIONS_UNKNOWN);
    const atMarket = { ...leg('E', 'entry', 'BUY', 0, 100, 'M'), price: null };
    expect(priceChangeRefusal({ positions: [], orders: [atMarket] }, atMarket, 101, null)).toMatch(/au marché n'a pas de prix/);
  });

  it('checks the market once shares are held, the entry still filling, and a stop entry moved past the price', () => {
    const partial = { positions: [held(40)], orders: [leg('E', 'entry', 'BUY', 100, 60), leg('S', 'stop', 'SELL', 99), leg('T', 'target', 'SELL', 110)] };
    expect(priceChangeRefusal(partial, partial.orders[2]!, 103, null)).toMatch(/s'exécuterait tout de suite : le cours est à 104/);
    const stopEntry = { ...leg('E', 'entry', 'BUY', 106, 100, 'P'), orderType: 'STP' as const };
    const waiting = { positions: [], orders: [stopEntry, leg('PS', 'stop', 'SELL', 101, 100, 'P')] };
    expect(priceChangeRefusal(waiting, stopEntry, 103, 104)).toMatch(/partirait tout de suite au marché : le cours est à 104/);
    expect(priceChangeRefusal(waiting, stopEntry, 105, 104)).toBeNull();
  });
});
