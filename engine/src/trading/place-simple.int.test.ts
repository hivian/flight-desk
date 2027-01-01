import { describe, expect, it } from 'vitest';
import { SimpleOrderRequest } from '../../../shared/schemas.ts';
import { OrderRefused } from '../broker/gateway.ts';
import { openDatabase } from '../db/database.ts';
import { ScriptedBroker, SimulationDouble } from '../test-fixtures.ts';
import { createDecisionStore } from './decision-store.ts';
import { DEFAULT_LIMIT_CONFIG } from './limit-store.ts';
import { placeSimpleOrder } from './place-simple.ts';

// The short of 30 SAN the double's account holds, SAN at 92.
const LAST = 92;
const stopOfShort = (overrides: Partial<SimpleOrderRequest> = {}) =>
  SimpleOrderRequest.parse({ kind: 'simple', clientOrderId: crypto.randomUUID(), mode: 'paper', symbol: 'SAN', action: 'BUY', orderType: 'STP', price: 96, qty: 30, ...overrides });

function setUp(maxOrderValue: number | null = null) {
  const broker = new ScriptedBroker();
  const store = createDecisionStore(openDatabase(':memory:'));
  const deps = { gateway: broker, store, limitConfig: DEFAULT_LIMIT_CONFIG, now: () => Date.UTC(2026, 10, 2, 15, 0), lastPrice: () => LAST, maxOrderValue };
  return { broker, store, deps };
}

describe('placeSimpleOrder', () => {
  it("trades a cryptocurrency in fractions under IBKR's rules: no stop order, no legs, a market buy for an amount", async () => {
    const { broker, deps } = setUp(100);
    await broker.follow({ symbol: 'BTC.USD', currency: 'USD', primaryExchange: 'ZEROHASH' });
    const btc = (overrides: Record<string, unknown> = {}) =>
      SimpleOrderRequest.parse({ kind: 'simple', clientOrderId: crypto.randomUUID(), mode: 'paper', symbol: 'BTC.USD', action: 'BUY', orderType: 'MKT', price: null, qty: 0.001, cashQty: 95, ...overrides });
    const at = { ...deps, lastPrice: () => 95_000 };
    expect(await placeSimpleOrder(at, btc({ orderType: 'STP', price: 90_000, cashQty: null }))).toEqual({ kind: 'invalid', issue: 'CRYPTO_ORDER_TYPE' });
    expect(await placeSimpleOrder(at, btc({ orderType: 'LMT', price: 90_000, cashQty: null, stop: 80_000 }))).toEqual({ kind: 'invalid', issue: 'CRYPTO_LEGS' });
    expect(await placeSimpleOrder(at, btc({ cashQty: null }))).toEqual({ kind: 'invalid', issue: 'CRYPTO_AMOUNT' });
    // The cap reads the amount; under it, the order leaves for that amount.
    expect(await placeSimpleOrder(at, btc({ cashQty: 120, qty: 0.0013 }))).toMatchObject({ kind: 'cap', notional: 120 * 0.92, cap: 100 });
    expect(await placeSimpleOrder(at, btc())).toMatchObject({ kind: 'placed' });
    // A limit sale of a fraction, listed as such; whole shares stay whole.
    expect(await placeSimpleOrder(at, btc({ action: 'SELL', orderType: 'LMT', price: 120_000, cashQty: null, qty: 0.0005 }))).toMatchObject({ kind: 'placed' });
    expect(broker.account().orders.find((o) => o.symbol === 'BTC.USD' && o.price === 120_000)).toMatchObject({ action: 'SELL', qty: 0.0005, ownedByDesk: true });
    expect(SimpleOrderRequest.safeParse({ kind: 'simple', clientOrderId: crypto.randomUUID(), mode: 'paper', symbol: 'SAN', action: 'BUY', orderType: 'LMT', price: 90, qty: 0.5 }).success).toBe(false);
  });

  it('adds a stop to a held position, with no decision nor limit, and lists it as its stop', async () => {
    const { broker, store, deps } = setUp();
    const order = stopOfShort();
    expect(await placeSimpleOrder(deps, order)).toMatchObject({ kind: 'placed', checks: [] });
    expect(broker.account().orders.find((o) => o.price === 96)).toMatchObject({ symbol: 'SAN', action: 'BUY', role: 'stop', qty: 30, ownedByDesk: true });
    // No decision of its own, nor a trade counted.
    expect(store.find(order.clientOrderId)).toBeUndefined();
    // Sent again under its key, it is found, not placed twice.
    const again = await placeSimpleOrder(deps, order);
    expect(again).toMatchObject({ kind: 'placed' });
    expect(broker.account().orders.filter((o) => o.price === 96)).toHaveLength(1);
  });

  it('pairs an exit added to a lone one, the rest of the bigger alone; cuts the exits after a partial market exit; closes the whole position as the close does', async () => {
    const broker = new ScriptedBroker({ fills: true });
    const { deps: base } = setUp();
    const last = broker.lastPrice('TTE')!;
    const deps = { ...base, gateway: broker, lastPrice: () => last };
    const cents = (value: number) => Math.round(value * 100) / 100;
    const tte = (overrides: Partial<SimpleOrderRequest> = {}) =>
      SimpleOrderRequest.parse({ kind: 'simple', clientOrderId: crypto.randomUUID(), mode: 'paper', symbol: 'TTE', action: 'SELL', orderType: 'STP', price: cents(last * 0.8), qty: 30, ...overrides });
    const mine = () => broker.account().orders.filter((o) => o.symbol === 'TTE' && o.ownedByDesk);
    // Long 30 at the market, then a stop alone.
    expect(await placeSimpleOrder(deps, tte({ action: 'BUY', orderType: 'MKT', price: null }))).toMatchObject({ kind: 'placed' });
    // A stop limit with its limit above the stop, for a sale: refused by the contract itself.
    expect(() => tte({ orderType: 'STPLMT', price: cents(last * 0.8), limitPrice: cents(last * 0.81) })).toThrow(/below the stop for a sale/);
    expect(await placeSimpleOrder(deps, tte())).toMatchObject({ kind: 'placed' });
    // A target on a third of the long that has its stop alone: a pair of ten (the one filled takes the other with it)
    // and the stop on the twenty others alone, at its price.
    expect(await placeSimpleOrder(deps, tte({ orderType: 'LMT', price: cents(last * 1.3), qty: 10 }))).toMatchObject({ kind: 'placed' });
    expect(mine().map((o) => [o.role, o.price, o.qty, o.bracket !== null])).toEqual([['target', cents(last * 1.3), 10, true], ['stop', cents(last * 0.8), 10, true], ['stop', cents(last * 0.8), 20, false]]);
    // A second target, on more than the stop alone covers: the exits would sell more than the position.
    expect(await placeSimpleOrder(deps, tte({ orderType: 'LMT', price: cents(last * 1.4), qty: 25 }))).toMatchObject({ kind: 'refused', reason: expect.stringContaining('already covers 30 shares') });
    // The target reached: ten sold, its stop gone with it, the stop on the twenty left as it was.
    broker.setPrice('TTE', cents(last * 1.3));
    expect(broker.account().positions.find((p) => p.symbol === 'TTE')).toMatchObject({ qty: 20 });
    expect(mine().map((o) => [o.role, o.qty])).toEqual([['stop', 20]]);
    // Half of what is left sold at the market: the stop is cut to what is left at once.
    expect(await placeSimpleOrder(deps, tte({ orderType: 'MKT', price: null, qty: 10 }))).toMatchObject({ kind: 'placed' });
    expect(broker.account().positions.find((p) => p.symbol === 'TTE')).toMatchObject({ qty: 10 });
    expect(mine().map((o) => o.qty)).toEqual([10]);
    // The rest at the market: the close itself, its stop gone with it.
    expect(await placeSimpleOrder(deps, tte({ orderType: 'MKT', price: null, qty: 10 }))).toMatchObject({ kind: 'placed', brokerOrderId: expect.stringContaining('CLOSE-TTE') });
    expect(mine()).toEqual([]);
    expect(broker.account().positions.find((p) => p.symbol === 'TTE')).toBeUndefined();
  });

  it('puts the lone stop back when its pair is refused, and says when it could not, or when the rest is missing', async () => {
    const target = () => stopOfShort({ orderType: 'LMT', price: 80, qty: 10 });
    const withStop = async () => {
      const { broker, deps } = setUp();
      expect(await placeSimpleOrder(deps, stopOfShort())).toMatchObject({ kind: 'placed' });
      const mine = () => broker.account().orders.filter((o) => o.symbol === 'SAN' && o.ownedByDesk).map((o) => [o.role, o.price, o.qty]);
      return { broker, deps, mine };
    };
    const refuse = async () => {
      throw new OrderRefused('margin');
    };
    // The stop was cancelled to join the pair: the pair refused, it stands again as it was.
    const back = await withStop();
    back.broker.placeExitPair = refuse;
    expect(await placeSimpleOrder(back.deps, target())).toEqual({ kind: 'pair_failed', reason: 'margin', what: 'stop', price: 96, restored: true });
    expect(back.mine()).toEqual([['stop', 96, 30]]);
    // Refused too: the position has no stop left, and it is said.
    const bare = await withStop();
    bare.broker.placeExitPair = refuse;
    bare.broker.placeSingle = refuse;
    expect(await placeSimpleOrder(bare.deps, target())).toMatchObject({ kind: 'pair_failed', restored: false });
    expect(bare.mine()).toEqual([]);
    // The pair placed, the stop on the twenty others refused: how many shares have none, and at what price.
    const short = await withStop();
    short.broker.placeSingle = refuse;
    expect(await placeSimpleOrder(short.deps, target())).toEqual({ kind: 'rest_failed', reason: 'margin', what: 'stop', price: 96, qty: 20 });
    expect(short.mine()).toEqual([['target', 80, 10], ['stop', 96, 10]]);
  });

  it('cuts a pair to what a partial exit at the market leaves, and drops the stop alone beside it', async () => {
    const broker = new ScriptedBroker({ fills: true });
    const { deps: base } = setUp();
    const deps = { ...base, gateway: broker };
    expect(await placeSimpleOrder(deps, stopOfShort())).toMatchObject({ kind: 'placed' });
    expect(await placeSimpleOrder(deps, stopOfShort({ orderType: 'LMT', price: 80, qty: 20 }))).toMatchObject({ kind: 'placed' });
    const mine = () => broker.account().orders.filter((o) => o.symbol === 'SAN' && o.ownedByDesk).map((o) => [o.role, o.qty]);
    expect(mine()).toEqual([['target', 20], ['stop', 20], ['stop', 10]]);
    // Fifteen of the thirty bought back: the pair covers the fifteen left, nothing beyond them.
    expect(await placeSimpleOrder(deps, stopOfShort({ orderType: 'MKT', price: null, qty: 15 }))).toMatchObject({ kind: 'placed' });
    expect(broker.account().positions.find((p) => p.symbol === 'SAN')?.qty).toBe(-15);
    expect(mine()).toEqual([['target', 15], ['stop', 15]]);
  });

  it('keeps a trailing stop trailing when a target pairs with it, and holds the time in force asked to an entry', async () => {
    const { broker, deps } = setUp();
    const trail = { unit: 'percent', value: 3 } as const;
    const mine = () => broker.account().orders.filter((o) => o.symbol === 'SAN' && o.ownedByDesk);
    expect(() => stopOfShort({ orderType: 'LMT', price: 80, trail })).toThrow(/trail/);
    // The short's stop, trailing from 96: an exit stays until cancelled, whatever time in force it asks.
    expect(await placeSimpleOrder(deps, stopOfShort({ trail, tif: 'DAY' }))).toMatchObject({ kind: 'placed' });
    expect(mine().map((o) => [o.role, o.price, o.trail, o.tif])).toEqual([['stop', 96, trail, 'GTC']]);
    // A target on a third of it: the pair's stop and the stop on the rest alone still trail.
    expect(await placeSimpleOrder(deps, stopOfShort({ orderType: 'LMT', price: 80, qty: 10 }))).toMatchObject({ kind: 'placed' });
    expect(mine().map((o) => [o.role, o.qty, o.trail ?? null])).toEqual([['target', 10, null], ['stop', 10, trail], ['stop', 20, trail]]);
    // An order that opens, past the short, for the day as asked.
    expect(await placeSimpleOrder(deps, stopOfShort({ orderType: 'LMT', price: 85, qty: 40, tif: 'DAY' }))).toMatchObject({ kind: 'placed' });
    expect(mine().find((o) => o.price === 85)).toMatchObject({ qty: 40, tif: 'DAY' });
  });

  it('refuses an exit the market would fill at once: a stop past the price, a limit through it', async () => {
    const { broker, deps } = setUp();
    // Buying back the short: its stop sits above the price, its target below.
    expect(await placeSimpleOrder(deps, stopOfShort({ price: 88 }))).toEqual({ kind: 'market', refusal: { kind: 'EXIT_THROUGH_MARKET', role: 'stop', last: LAST } });
    expect(await placeSimpleOrder(deps, stopOfShort({ orderType: 'LMT', price: 96 }))).toEqual({ kind: 'market', refusal: { kind: 'EXIT_THROUGH_MARKET', role: 'target', last: LAST } });
    // Past the position, a buy stop opens a long: under the price, it is an entry past it.
    expect(await placeSimpleOrder(deps, stopOfShort({ price: 88, qty: 40 }))).toEqual({ kind: 'market', refusal: { kind: 'STOP_ENTRY_PAST_PRICE', side: 'LONG', last: LAST } });
    expect(await placeSimpleOrder({ ...deps, lastPrice: () => null }, stopOfShort())).toEqual({ kind: 'no_price', orderType: 'STP' });
    expect(broker.calls).toEqual([]);
  });

  it('holds the cap per order back from an order that closes a position, not from one that opens', async () => {
    const { deps } = setUp(1_000);
    expect(await placeSimpleOrder(deps, stopOfShort())).toMatchObject({ kind: 'placed' });
    expect(await placeSimpleOrder(deps, stopOfShort({ qty: 40 }))).toMatchObject({ kind: 'cap', cap: 1_000 });
  });

  it('fills once its price is reached, as IBKR would, and its fill carries its reference', async () => {
    const broker = new ScriptedBroker({ fills: true });
    const { deps } = setUp();
    // A buy limit under the price, the short's target: filled once the price comes down to it.
    const order = stopOfShort({ orderType: 'LMT', price: 80 });
    expect(await placeSimpleOrder({ ...deps, gateway: broker }, order)).toMatchObject({ kind: 'placed' });
    expect(broker.account().positions.find((p) => p.symbol === 'SAN')?.qty).toBe(-30);
    broker.setPrice('SAN', 79);
    expect(broker.account().positions.find((p) => p.symbol === 'SAN')).toBeUndefined();
    expect((await broker.executions()).at(-1)).toMatchObject({ symbol: 'SAN', side: 'BUY', qty: 30, orderRef: order.clientOrderId });
  });

  it('sends one at the market without a price, filled at the last one, and never without a live price', async () => {
    const broker = new ScriptedBroker({ fills: true });
    const { deps } = setUp();
    const market = stopOfShort({ orderType: 'MKT', price: null, qty: 10 });
    expect(await placeSimpleOrder({ ...deps, lastPrice: () => null }, market)).toEqual({ kind: 'no_price', orderType: 'MKT' });
    expect(await placeSimpleOrder({ ...deps, gateway: broker }, market)).toMatchObject({ kind: 'placed' });
    expect(broker.account().positions.find((p) => p.symbol === 'SAN')).toMatchObject({ qty: -20 });
    // The whole position at the market is the close itself: refused while an order from elsewhere sits on the stock.
    expect(await placeSimpleOrder({ ...deps, gateway: broker }, stopOfShort({ orderType: 'MKT', price: null, qty: 20 }))).toMatchObject({ kind: 'exit_refused', reason: expect.stringContaining('outside the desk') });
    expect(() => stopOfShort({ orderType: 'MKT' })).toThrow();
  });

  it('attaches its stop and target ticked, each optional, working once it fills; never to an exit, nor on the wrong side', async () => {
    const broker = new ScriptedBroker({ fills: true });
    const { deps } = setUp();
    // MC is in no list by default: followed first, as the trader would.
    await broker.follow({ symbol: 'MC', currency: 'EUR', primaryExchange: 'Euronext' });
    const buy = (overrides: Partial<SimpleOrderRequest>) => stopOfShort({ symbol: 'MC', orderType: 'MKT', price: null, qty: 10, ...overrides });
    const last = broker.lastPrice('MC')!;
    const stop = Math.floor(last * 0.95);
    const target = Math.ceil(last * 1.1);
    expect(await placeSimpleOrder({ ...deps, gateway: broker, lastPrice: () => last }, buy({ stop, target }))).toMatchObject({ kind: 'placed' });
    expect(broker.account().positions.find((p) => p.symbol === 'MC')?.qty).toBe(10);
    const legs = broker.account().orders.filter((o) => o.symbol === 'MC');
    expect(legs.map(({ role, action, price, qty }) => ({ role, action, price, qty }))).toEqual([
      { role: 'target', action: 'SELL', price: target, qty: 10 },
      { role: 'stop', action: 'SELL', price: stop, qty: 10 },
    ]);
    expect(new Set(legs.map((o) => o.bracket)).size).toBe(1);
    // The stop alone, above the price: the wrong side.
    expect(await placeSimpleOrder({ ...deps, gateway: broker, lastPrice: () => last }, buy({ stop: Math.ceil(last * 1.05) }))).toEqual({ kind: 'invalid', issue: 'STOP_WRONG_SIDE' });
    // Buying back the short of SAN closes it: no legs.
    expect(await placeSimpleOrder({ ...deps, gateway: broker }, stopOfShort({ target: 80 }))).toEqual({ kind: 'invalid', issue: 'LEGS_ON_EXIT' });
  });

  it('never leaves on the other account', async () => {
    const { broker, deps } = setUp();
    expect(await placeSimpleOrder(deps, stopOfShort({ mode: 'live' }))).toEqual({ kind: 'wrong_account', ordered: 'live' });
    expect(broker.calls).toEqual([]);
  });

  it('keeps an order alone on the account it was prepared on, the Simulation and the demo account apart', async () => {
    const { broker: demo, deps } = setUp();
    const simulation = new SimulationDouble();
    expect(await placeSimpleOrder(deps, stopOfShort({ mode: 'sim' }))).toEqual({ kind: 'wrong_account', ordered: 'sim' });
    expect(await placeSimpleOrder({ ...deps, gateway: simulation }, stopOfShort())).toEqual({ kind: 'wrong_account', ordered: 'paper' });
    expect([simulation.calls, demo.calls]).toEqual([[], []]);
    expect(await placeSimpleOrder({ ...deps, gateway: simulation }, stopOfShort({ mode: 'sim' }))).toMatchObject({ kind: 'placed' });
  });
});
