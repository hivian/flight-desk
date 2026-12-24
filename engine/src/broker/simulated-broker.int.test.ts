import { describe, expect, it } from 'vitest';
import type { BrokerExecution } from './gateway.ts';
import { SIM_CASH_USD } from './simulated-broker.ts';
import { fakeSimulation } from '../testing/fake-alpaca.ts';
import { OrderRefused } from './gateway.ts';

// Friday 18 Dec. 2026, 11:02 in New York: the plan's trades are those of 10:47, in the session.
const NOW = Date.parse('2026-12-18T16:02:00Z');
const IN_SESSION = Date.parse('2026-12-18T15:47:00Z');
const stock = (symbol: string) => ({ symbol, currency: 'USD', primaryExchange: 'NASDAQ' }) as const;
const fill = (symbol: string, side: 'BUY' | 'SELL', qty: number, price: number): BrokerExecution => ({ execId: `${symbol}-${side}`, permId: 1, orderRef: null, symbol, currency: 'USD', side, qty, price, executedAt: NOW - 86_400_000, fxToBase: 1, commission: 0 });

// The Simulation's margin, Reg T as IBKR applies it to stocks.
describe('the Simulation as a margin account', () => {
  it('lends up to twice its value to open a position, and refuses an order past it, as IBKR does', async () => {
    const { broker } = await fakeSimulation({ now: () => NOW, follow: [stock('AAPL')] });
    const last = broker.lastPrice('AAPL')!;
    // Nothing held: the whole value is free, twice of it to buy.
    expect(broker.account().balances).toMatchObject({ availableFunds: SIM_CASH_USD, buyingPower: 2 * SIM_CASH_USD, initMargin: 0, maintMargin: 0, excessLiquidity: SIM_CASH_USD });
    // Its initial margin, half of what it buys, past the account's value: refused, nothing placed.
    const big = Math.ceil((2 * SIM_CASH_USD) / last) + 1;
    await expect(broker.placeSingle({ ref: 'big', symbol: 'AAPL', action: 'BUY', orderType: 'LMT', price: last, qty: big })).rejects.toThrow(/your equity of .* does not cover the .* margin it needs/);
    expect(broker.account().orders).toEqual([]);
    // Within it: placed. A second one, the first still waiting, is counted with it.
    const half = Math.floor(SIM_CASH_USD / last);
    await broker.placeSingle({ ref: 'half', symbol: 'AAPL', action: 'BUY', orderType: 'LMT', price: last, qty: half });
    await expect(broker.placeSingle({ ref: 'again', symbol: 'AAPL', action: 'BUY', orderType: 'LMT', price: last, qty: half + 2 })).rejects.toThrow(/your equity of .* does not cover the .* margin it needs/);
    broker.close();
  });

  it('sells short, the proceeds in cash and 30% of the short to keep, against a quarter of a long', async () => {
    const { broker, alpaca } = await fakeSimulation({ now: () => NOW, follow: [stock('TSLA')] });
    // A limit under the market sells at once, at the last price.
    const last = broker.lastPrice('TSLA')!;
    await broker.placeSingle({ ref: 'short', symbol: 'TSLA', action: 'SELL', orderType: 'LMT', price: last - 5, qty: 100 });
    expect(broker.account().positions.map((p) => [p.symbol, p.qty])).toEqual([['TSLA', -100]]);
    const [sold] = await broker.executions();
    expect(sold).toMatchObject({ side: 'SELL', qty: 100, price: last });
    await expect.poll(() => broker.account().feed?.state).toBe('live');
    alpaca.trade('TSLA', 250, IN_SESSION);
    await expect.poll(() => broker.lastPrice('TSLA')).toBe(250);
    const short = broker.account();
    // The proceeds in cash, IBKR's commission off them.
    expect(short.balances!.cash).toBeCloseTo(SIM_CASH_USD + 100 * last - sold!.commission!, 6);
    expect(short.nav).toBeCloseTo(short.balances!.cash - 100 * 250, 6);
    expect(short.balances).toMatchObject({ initMargin: 12_500, maintMargin: 7_500 });
    broker.close();

    // The same value held long: a quarter of it to keep.
    const long = await fakeSimulation({ now: () => NOW, follow: [stock('TSLA')], journal: [fill('TSLA', 'BUY', 100, 250)] });
    expect(long.broker.account().balances).toMatchObject({ initMargin: 0.5 * 100 * long.broker.lastPrice('TSLA')!, maintMargin: 0.25 * 100 * long.broker.lastPrice('TSLA')! });
    long.broker.close();
  });

  it('counts the cushion over the maintenance, lets an order that takes a position down go past it, and refuses one that adds', async () => {
    // 400 AAPL bought at 200 on margin (80,000 for 50,000 of cash), the price fallen since.
    const { broker, alpaca } = await fakeSimulation({ now: () => NOW, follow: [stock('AAPL'), stock('MSFT')], journal: [fill('AAPL', 'BUY', 400, 200)] });
    await expect.poll(() => broker.account().feed?.state).toBe('live');
    alpaca.trade('AAPL', 150, IN_SESSION);
    await expect.poll(() => broker.lastPrice('AAPL')).toBe(150);
    const account = broker.account();
    // Cash 50,000 - 80,000; value 60,000: equity 30,000; maintenance a quarter of 60,000.
    expect(account.nav).toBeCloseTo(30_000, 6);
    expect(account.balances).toMatchObject({ cash: -30_000, initMargin: 30_000, maintMargin: 15_000, availableFunds: 0, excessLiquidity: 15_000, buyingPower: 0 });
    expect(account.marginCushion).toBeCloseTo(0.5, 6);
    // No room left: a new position refused, half of the one held sold.
    await expect(broker.placeSingle({ ref: 'more', symbol: 'MSFT', action: 'BUY', orderType: 'LMT', price: 400, qty: 1 })).rejects.toThrow(/your equity of .* does not cover the .* margin it needs/);
    await broker.placeSingle({ ref: 'less', symbol: 'AAPL', action: 'SELL', orderType: 'LMT', price: 151, qty: 200 });
    expect(broker.account().orders.map((o) => o.symbol)).toEqual(['AAPL']);
    broker.close();
  });
});

// A bracket and the orders around a position, matched on the prices a stock trades at in the session.
describe('the orders of the Simulation', () => {
  const START = 100;
  async function trading(journal: BrokerExecution[] = []) {
    const { broker, alpaca } = await fakeSimulation({ now: () => NOW, follow: [stock('AAPL')], journal });
    await expect.poll(() => broker.account().feed?.state).toBe('live');
    const priceAt = async (price: number) => {
      alpaca.trade('AAPL', price, IN_SESSION);
      await expect.poll(() => broker.lastPrice('AAPL')).toBe(price);
    };
    await priceAt(START);
    const orders = () => broker.account().orders.map((o) => [o.role, o.price, o.qty]);
    const held = () => broker.account().positions.find((p) => p.symbol === 'AAPL')?.qty ?? 0;
    return { broker, priceAt, orders, held };
  }
  const bracket = { ref: 'plan-1', symbol: 'AAPL', side: 'LONG', orderType: 'LMT', entry: 98, stop: 95, target: 106, qty: 10 } as const;

  it('keeps the stop and the target of a bracket asleep until its entry fills, then sells at the target and drops the stop', async () => {
    const { broker, priceAt, orders, held } = await trading();
    await broker.placeBracket(bracket);
    expect(orders()).toEqual([['entry', 98, 10], ['target', 106, 10], ['stop', 95, 10]]);
    // The target's price reached with nothing bought: no sale of shares not held.
    await priceAt(107);
    expect(held()).toBe(0);
    expect(orders()).toHaveLength(3);
    await priceAt(97.5);
    expect(held()).toBe(10);
    expect(orders()).toEqual([['target', 106, 10], ['stop', 95, 10]]);
    await priceAt(106.4);
    expect(held()).toBe(0);
    expect(orders()).toEqual([]);
    // Each at its price or better, under the reference of the plan.
    expect((await broker.executions()).map((e) => [e.side, e.qty, e.price, e.orderRef])).toEqual([['BUY', 10, 97.5, 'plan-1'], ['SELL', 10, 106.4, 'plan-1']]);
    broker.close();
  });

  it('stops a short out at the market once its stop is touched, a gap past it included, and drops the target', async () => {
    const { broker, priceAt, orders, held } = await trading();
    await broker.placeBracket({ ...bracket, side: 'SHORT', entry: 100, stop: 104, target: 90 });
    expect(held()).toBe(-10);
    await priceAt(105.5);
    expect(held()).toBe(0);
    expect(orders()).toEqual([]);
    expect((await broker.executions()).at(-1)).toMatchObject({ side: 'BUY', price: 105.5 });
    broker.close();
  });

  it('answers a resend with the order already placed, and sends none on a stock without a price', async () => {
    const { broker, orders } = await trading();
    const placed = await broker.placeBracket(bracket);
    expect(await broker.placeBracket(bracket)).toEqual(placed);
    expect(orders()).toHaveLength(3);
    expect(await broker.placedUnder('plan-1')).toEqual(placed);
    expect(await broker.placedUnder('plan-2')).toBeNull();
    await expect(broker.placeBracket({ ...bracket, ref: 'plan-3', symbol: 'MC' })).rejects.toBeInstanceOf(OrderRefused);
    broker.close();
  });

  it('takes the stop and the target away with an entry cancelled, moves and resizes a leg, and knows no other order', async () => {
    const { broker, orders } = await trading();
    await broker.placeBracket(bracket);
    const id = (role: string) => broker.account().orders.find((o) => o.role === role)!.id;
    await broker.changeOrderPrice(id('stop'), 96);
    await broker.changeOrderQty(id('target'), 4);
    expect(orders()).toEqual([['entry', 98, 10], ['target', 106, 4], ['stop', 96, 10]]);
    await broker.cancelOrder(id('entry'));
    expect(orders()).toEqual([]);
    await expect(broker.cancelOrder('elsewhere')).rejects.toThrow('Order not found');
    broker.close();
  });

  it('leaves the stop on the shares a smaller target of its pair did not sell', async () => {
    const { broker, priceAt, orders, held } = await trading([fill('AAPL', 'BUY', 30, 100)]);
    await broker.placeExitPair({ ref: 'pair', symbol: 'AAPL', action: 'SELL', qty: 30, stop: 95, target: 110 });
    await broker.changeOrderQty(broker.account().orders.find((o) => o.role === 'target')!.id, 10);
    await priceAt(111);
    expect(held()).toBe(20);
    expect(orders()).toEqual([['stop', 95, 20]]);
    await priceAt(94);
    expect(held()).toBe(0);
    expect(orders()).toEqual([]);
    broker.close();
  });

  it('trails a stop by its percent behind the best price, never back, and closes the position with its orders at the market', async () => {
    const { broker, priceAt, orders, held } = await trading([fill('AAPL', 'BUY', 10, 100)]);
    await broker.placeSingle({ ref: 'trail', symbol: 'AAPL', action: 'SELL', orderType: 'STP', price: 95, qty: 10, trail: { unit: 'percent', value: 5 } });
    await priceAt(120);
    expect(orders()).toEqual([['stop', 114, 10]]);
    await priceAt(116);
    expect(orders()).toEqual([['stop', 114, 10]]);
    await broker.closePosition('AAPL');
    expect(held()).toBe(0);
    expect(orders()).toEqual([]);
    await expect(broker.closePosition('AAPL')).rejects.toThrow('No AAPL position');
    broker.close();
  });

  it('finds a US stock it does not follow, follows it at its price, and lets it go', async () => {
    const { broker } = await trading();
    expect(await broker.searchSymbols('nvda')).toEqual([expect.objectContaining({ symbol: 'NVDA', currency: 'USD' })]);
    expect(broker.lastPrice('NVDA')).toBeUndefined();
    expect(await broker.follow(stock('NVDA'))).toMatchObject({ symbol: 'NVDA', currency: 'USD' });
    expect(broker.lastPrice('NVDA')).toBeGreaterThan(0);
    broker.unfollow('NVDA');
    expect(broker.instruments().map((i) => i.symbol)).toEqual(['AAPL']);
    broker.close();
  });
});
