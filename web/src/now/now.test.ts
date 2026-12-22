import { describe, expect, it } from 'vitest';
import { checks, DEFAULT_LIMIT_CONFIG } from '../../../shared/risk.ts';
import type { Account, OpenPosition, WorkingOrder } from '../../../shared/schemas.ts';
import { dayRoom, heldNow, nearLevel } from './now.ts';

const position = (patch: Partial<OpenPosition>): OpenPosition => ({ symbol: 'AAPL', currency: 'USD', qty: 20, avgCost: 182, marketPrice: 187, tracked: true, ...patch });
const order = (patch: Partial<WorkingOrder>): WorkingOrder => ({ id: '1', symbol: 'AAPL', action: 'SELL', role: 'stop', price: 176, qty: 20, ownedByDesk: true, bracket: null, ...patch });
const read = (positions: OpenPosition[], orders: WorkingOrder[], quotes = {}) => heldNow({ positions, orders, fxToBase: { USD: 0.5 } }, quotes);

describe('now', () => {
  it('measures a long and a short from the last quote, else the broker’s price, down to their stops, in the account’s currency', () => {
    const [long, short] = read(
      [position({}), position({ symbol: 'TSLA', qty: -10, avgCost: 250, marketPrice: 244 })],
      [order({}), order({ role: 'target', price: 194 }), order({ symbol: 'TSLA', action: 'BUY', price: 262, qty: 10 })],
      { AAPL: { last: 188 } },
    );
    // 20 × (188 − 182) × 0.5, 20 × (188 − 176) × 0.5; then 10 × (250 − 244) × 0.5, 10 × (262 − 244) × 0.5.
    expect(long).toMatchObject({ price: 188, pnl: 60, stops: [176], targets: [194], bare: 0, atStops: 120 });
    expect(short).toMatchObject({ price: 244, pnl: 30, stops: [262], targets: [], bare: 0, atStops: 90 });
  });

  it('counts the shares no working stop covers, the stop of an entry not filled among those that guard nothing', () => {
    const waiting = [order({ id: 'e', action: 'BUY', role: 'entry', price: 185, qty: 20, bracket: 'b' }), order({ id: 's', bracket: 'b' }), order({ id: 't', role: 'target', price: 199, bracket: 'b' })];
    expect(read([position({})], waiting)[0]).toMatchObject({ stops: [], targets: [], bare: 20, atStops: 0 });
    expect(read([position({})], [order({ qty: 5 })])[0]).toMatchObject({ bare: 15, atStops: 5 * 11 * 0.5 });
    // Two stops, the first the price would meet ahead; more shares than held: the farthest count first.
    expect(read([position({})], [order({ id: 'a', price: 180, qty: 20 }), order({ id: 'b', price: 170, qty: 10 })])[0]).toMatchObject({ stops: [180, 170], bare: 0, atStops: (10 * 17 + 10 * 7) * 0.5 });
  });

  it('makes nothing up: without a price or a rate the figures are missing, and no level is said near', () => {
    const [blind, foreign] = read([position({ marketPrice: Number.NaN }), position({ symbol: 'AIR', currency: 'EUR' })], [order({})]);
    expect(blind!.pnl).toBeNaN();
    expect(blind!.atStops).toBeNaN();
    expect(nearLevel(blind!)).toBeNull();
    expect(foreign!.pnl).toBeNaN();
  });

  it('says a level within 1 % of the price, one already past too, the stop before the target', () => {
    const near = (price: number, levels: WorkingOrder[], qty = 20) => nearLevel(read([position({ marketPrice: price, qty })], levels)[0]!);
    const target = order({ role: 'target', price: 194 });
    expect(near(187, [order({}), target])).toBeNull();
    expect(near(193, [order({}), target])).toMatchObject({ role: 'target', level: 194 });
    expect(near(177, [order({}), target])).toMatchObject({ role: 'stop', level: 176 });
    expect(near(175, [order({}), target])!.pct).toBeLessThan(0);
    expect(near(193, [order({ action: 'BUY', price: 194 })], -20)).toMatchObject({ role: 'stop', level: 194 });
  });

  it('leaves of the day what the ticket would let an order risk', () => {
    const account = { nav: 50_000, dayPnl: -250, marginCushion: 1, tradesToday: 0, positions: [], orders: [] } as unknown as Account;
    const { limit, used, left } = dayRoom(account, DEFAULT_LIMIT_CONFIG);
    expect({ limit, used, left }).toEqual({ limit: 750, used: 250, left: 500 });
    const order = { qty: 1, riskAmount: left, riskPct: (left / account.nav) * 100, rewardR: 0, rewardAmount: 0, notional: 0, notionalPct: 0 };
    const day = checks(order, account, DEFAULT_LIMIT_CONFIG).find((c) => c.kind === 'DAY_LOSS_PCT')!;
    expect(day.measured).toBeCloseTo(day.limit);
    expect(dayRoom({ ...account, dayPnl: 900 }, DEFAULT_LIMIT_CONFIG).left).toBe(750);
    expect(dayRoom({ ...account, dayPnl: Number.NaN }, DEFAULT_LIMIT_CONFIG).left).toBeNaN();
  });
});
