import { describe, expect, it } from 'vitest';
import type { LabOrder } from '../../../shared/lab.ts';
import type { Bar } from '../../../shared/schemas.ts';
import { commissionOf, fillsOnBar, navOf, settle } from './ledger.ts';
import { legAction } from '../../../shared/orders.ts';

const bar = (open: number, high: number, low: number, close: number): Bar => ({ time: 1, open, high, low, close, volume: 1000 });

const leg = (role: LabOrder['role'], price: number | null, overrides: Partial<LabOrder> = {}): LabOrder => ({
  id: `${overrides.bracket ?? 'b1'}-${role}`,
  symbol: 'AIR',
  currency: 'EUR',
  side: 'LONG',
  role,
  orderType: role === 'entry' ? 'LMT' : role === 'stop' ? 'STP' : 'LMT',
  price,
  qty: 10,
  bracket: 'b1',
  status: 'working',
  placedAt: 0,
  filledAt: null,
  decision: null,
  ...overrides,
});

const longBracket = (entry: number | null, stop: number, target: number, orderType: LabOrder['orderType'] = 'LMT') => [leg('entry', entry, { orderType }), leg('stop', stop), leg('target', target)];
const shortBracket = (entry: number, stop: number, target: number) => [leg('entry', entry, { side: 'SHORT' }), leg('stop', stop, { side: 'SHORT' }), leg('target', target, { side: 'SHORT' })];

describe('fillsOnBar', () => {
  it('fills a limit entry at its price once the bar reaches it, and leaves its exits waiting', () => {
    const { fills, working, cancelled } = fillsOnBar(longBracket(100, 95, 110), bar(101, 103, 99.5, 102), 0.01);
    expect(fills.map((f) => [f.order.role, f.price, f.action])).toEqual([['entry', 100, 'BUY']]);
    expect(working.map((o) => o.role).sort()).toEqual(['stop', 'target']);
    expect(cancelled).toEqual([]);
  });

  it('does not fill a limit entry the bar never reaches', () => {
    const { fills, working } = fillsOnBar(longBracket(100, 95, 110), bar(101, 103, 100.5, 102), 0.01);
    expect(fills).toEqual([]);
    expect(working).toHaveLength(3);
  });

  it('fills a limit entry at the open when the bar gaps through it, and a market entry at the open', () => {
    expect(fillsOnBar(longBracket(100, 95, 110), bar(98, 103, 97, 102), 0.01).fills[0]!.price).toBe(98);
    expect(fillsOnBar(longBracket(null, 95, 110, 'MKT'), bar(104, 106, 103, 105), 0.01).fills[0]!.price).toBe(104.01);
  });

  it('fills a stop entry at its price, or at the open past it', () => {
    expect(fillsOnBar(longBracket(100, 95, 110, 'STP'), bar(99, 101, 98, 100.5), 0.01).fills[0]!.price).toBe(100.01);
    expect(fillsOnBar(longBracket(100, 95, 110, 'STP'), bar(102, 104, 101, 103), 0.01).fills[0]!.price).toBe(102);
  });

  it('fills the target at its price and cancels the stop with it, once the entry is in', () => {
    const exits = [leg('stop', 95), leg('target', 110)];
    const { fills, working, cancelled } = fillsOnBar(exits, bar(105, 112, 104, 111), 0.01);
    expect(fills.map((f) => [f.order.role, f.price, f.action])).toEqual([['target', 110, 'SELL']]);
    expect(working).toEqual([]);
    expect(cancelled.map((o) => o.role)).toEqual(['stop']);
  });

  it('fills the stop at the open when the bar gaps through it', () => {
    const { fills } = fillsOnBar([leg('stop', 95), leg('target', 110)], bar(92, 94, 90, 93), 0.01);
    expect(fills.map((f) => [f.order.role, f.price])).toEqual([['stop', 92]]);
  });

  it('fills a stop a tick through its price, the market taking its due', () => {
    expect(fillsOnBar([leg('stop', 95), leg('target', 110)], bar(100, 101, 94, 96), 0.01).fills.map((f) => [f.order.role, f.price])).toEqual([['stop', 94.99]]);
  });

  it('lets the stop win when the stop and the target are both reached on one bar', () => {
    const { fills, cancelled } = fillsOnBar([leg('stop', 95), leg('target', 110)], bar(100, 111, 94, 100), 0.01);
    expect(fills.map((f) => f.order.role)).toEqual(['stop']);
    expect(cancelled.map((o) => o.role)).toEqual(['target']);
  });

  it('on the bar that fills the entry, fills a reached stop at its price and makes the target wait', () => {
    const touched = fillsOnBar(longBracket(100, 95, 110), bar(101, 112, 94, 100), 0.01);
    expect(touched.fills.map((f) => [f.order.role, f.price])).toEqual([
      ['entry', 100],
      ['stop', 94.99],
    ]);
    expect(touched.cancelled.map((o) => o.role)).toEqual(['target']);
    const ran = fillsOnBar(longBracket(100, 95, 110), bar(101, 112, 99, 111), 0.01);
    expect(ran.fills.map((f) => f.order.role)).toEqual(['entry']);
    expect(ran.working.map((o) => o.role).sort()).toEqual(['stop', 'target']);
  });

  it('mirrors every rule for a short', () => {
    const entered = fillsOnBar(shortBracket(100, 105, 90), bar(99, 100.5, 98, 99), 0.01);
    expect(entered.fills.map((f) => [f.order.role, f.price, f.action])).toEqual([['entry', 100, 'SELL']]);
    const exits = [leg('stop', 105, { side: 'SHORT' }), leg('target', 90, { side: 'SHORT' })];
    expect(fillsOnBar(exits, bar(98, 99, 89, 91), 0.01).fills.map((f) => [f.order.role, f.price, f.action])).toEqual([['target', 90, 'BUY']]);
    expect(fillsOnBar(exits, bar(107, 108, 106, 107), 0.01).fills.map((f) => [f.order.role, f.price])).toEqual([['stop', 107]]);
  });

  it('cuts a bigger sibling down to what the pair left, and rounds fills to the tick', () => {
    const exits = [leg('stop', 95, { qty: 30 }), leg('target', 110.004, { qty: 10 })];
    const { fills, working, cancelled } = fillsOnBar(exits, bar(105, 112, 104, 111), 0.01);
    expect(fills[0]!.price).toBe(110);
    expect(working.map((o) => [o.role, o.qty])).toEqual([['stop', 20]]);
    expect(cancelled).toEqual([]);
  });

  it('names the action of each leg by the side', () => {
    expect(legAction('LONG', 'entry')).toBe('BUY');
    expect(legAction('LONG', 'stop')).toBe('SELL');
    expect(legAction('SHORT', 'entry')).toBe('SELL');
    expect(legAction('SHORT', 'target')).toBe('BUY');
  });
});

describe('commissionOf', () => {
  it("follows IBKR's fixed pricing: half a cent a share, a dollar at least, one percent of the value at most", () => {
    expect(commissionOf(10, 100)).toBe(1);
    expect(commissionOf(500, 100)).toBe(2.5);
    expect(commissionOf(100, 0.5)).toBe(0.5);
  });
});

describe('settle', () => {
  it('moves the cash in the base currency with the commission, and the shares with their average cost', () => {
    const bought = settle(10_000, { qty: 0, avgCost: 0 }, { action: 'BUY', qty: 10, price: 100 }, 0.9, 2);
    expect(bought).toEqual({ cash: 10_000 - 900 - 2, held: { qty: 10, avgCost: 100 } });
    const added = settle(bought.cash, bought.held, { action: 'BUY', qty: 10, price: 110 }, 0.9, 2);
    expect(added.held).toEqual({ qty: 20, avgCost: 105 });
    const sold = settle(added.cash, added.held, { action: 'SELL', qty: 20, price: 120 }, 0.9, 2);
    expect(sold.held).toEqual({ qty: 0, avgCost: 0 });
    expect(sold.cash).toBeCloseTo(10_000 - 902 - 992 + 2160 - 2);
  });
});

describe('navOf', () => {
  it('adds the positions at their last price in the base currency, a short against', () => {
    const last = (symbol: string) => ({ AIR: 150, AAPL: 200 })[symbol] ?? null;
    expect(navOf(5000, [{ symbol: 'AIR', currency: 'EUR', qty: 10 }, { symbol: 'AAPL', currency: 'USD', qty: -5 }], last, { EUR: 1, USD: 0.9, HKD: 0.11 })).toBeCloseTo(5000 + 1500 - 900);
  });
});
