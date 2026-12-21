import { describe, expect, it } from 'vitest';
import type { BrokerExecution } from '../broker/gateway.ts';
import { matchTrades } from './match-trades.ts';

let sequence = 0;
const fill = (side: BrokerExecution['side'], qty: number, price: number, overrides: Partial<BrokerExecution> = {}): BrokerExecution => {
  sequence += 1;
  return {
    execId: `exec-${String(sequence).padStart(3, '0')}`,
    permId: sequence,
    orderRef: null,
    symbol: 'AIR',
    currency: 'EUR',
    side,
    qty,
    price,
    executedAt: Date.UTC(2026, 10, 3, 9, 0, sequence),
    fxToBase: 1,
    commission: 0,
    ...overrides,
  };
};

describe('matchTrades', () => {
  it('builds a trade from partial entries and exits, net of commissions, in the base currency', () => {
    const fills = [
      fill('BUY', 10, 100, { currency: 'USD', fxToBase: 0.9, commission: 1, orderRef: 'decision-1' }),
      fill('BUY', 10, 110, { currency: 'USD', fxToBase: 0.9, commission: 1 }),
      fill('SELL', 5, 120, { currency: 'USD', fxToBase: 0.9, commission: 1 }),
      fill('SELL', 15, 130, { currency: 'USD', fxToBase: 0.9, commission: 1 }),
    ];
    const [trade] = matchTrades(fills, {});

    expect(trade).toMatchObject({
      side: 'LONG',
      currency: 'USD',
      qty: 20,
      entryPrice: 105,
      exitPrice: 127.5,
      openedAt: fills[0]!.executedAt,
      closedAt: fills[3]!.executedAt,
      commissions: 4,
      entryFxToBase: 0.9,
      orderRefs: ['decision-1'],
    });
    // (5 × 120 + 15 × 130 − 10 × 100 − 10 × 110) × 0.9 − 4
    expect(trade!.pnl).toBeCloseTo(450 * 0.9 - 4);
  });

  it('closes a long and opens a short when one fill crosses zero, splitting its commission', () => {
    const [long, short] = matchTrades([fill('BUY', 10, 50), fill('SELL', 15, 55, { commission: 3 })], { AIR: -5 });

    expect(long).toMatchObject({ side: 'LONG', qty: 10, exitPrice: 55, pnl: 50 - 2, commissions: 2 });
    expect(short).toMatchObject({ side: 'SHORT', qty: 5, entryPrice: 55, closedAt: null, pnl: null, commissions: 1 });
  });

  it('reads a short trade the right way round', () => {
    const [trade] = matchTrades([fill('SELL', 30, 150), fill('BUY', 30, 140)], {});
    expect(trade).toMatchObject({ side: 'SHORT', pnl: 300 });
  });

  it('marks the entry unknown for a position already open before the first recorded fill', () => {
    const [trade] = matchTrades([fill('SELL', 31, 670, { symbol: 'DE', currency: 'USD', fxToBase: 0.9 })], { DE: 0 });

    expect(trade).toMatchObject({ symbol: 'DE', side: 'LONG', qty: 31, entryPrice: null, exitPrice: 670, pnl: null });
    expect(trade!.closedAt).not.toBeNull();
  });

  it('keeps a trade open while the broker still holds the position, and separates stocks', () => {
    const trades = matchTrades([fill('BUY', 5, 80, { symbol: 'TTE' }), fill('BUY', 3, 150)], { TTE: 5, AIR: 3 });

    expect(trades.map((t) => [t.symbol, t.side, t.qty, t.closedAt])).toEqual([
      ['TTE', 'LONG', 5, null],
      ['AIR', 'LONG', 3, null],
    ]);
  });

  it('sizes an open trade at the position held now, its largest size kept apart for the risk', () => {
    const [scaled] = matchTrades([fill('BUY', 50, 100), fill('SELL', 30, 110)], { AIR: 20 });
    expect(scaled).toMatchObject({ qty: 20, maxQty: 50, entryPrice: 100, exitPrice: 110, closedAt: null });

    // A round trip on top of a position held before the first fill: one open trade, of the broker's 20 shares.
    const [earlier] = matchTrades([fill('BUY', 49, 176.5), fill('SELL', 49, 182.07)], { AIR: 20 });
    expect(earlier).toMatchObject({ qty: 20, maxQty: 69, entryPrice: null, closedAt: null });
  });

  it('reads the fills alone while IBKR has not listed the positions, rather than as a reversed trade', () => {
    const [trade] = matchTrades([fill('BUY', 5, 80, { symbol: 'TTE' })], null);

    expect([trade!.side, trade!.qty, trade!.closedAt]).toEqual(['LONG', 5, null]);
  });

  it('treats a missing commission as not known yet rather than as a cost', () => {
    const [trade] = matchTrades([fill('BUY', 1, 83.57, { commission: null }), fill('SELL', 1, 83.58, { commission: 3 })], {});
    expect(trade).toMatchObject({ commissions: 3 });
    expect(trade!.pnl).toBeCloseTo(0.01 - 3);
  });
});
