import { describe, expect, it } from 'vitest';
import type { BrokerExecution } from './gateway.ts';
import { SIM_CASH_USD } from './simulated-broker.ts';
import { fakeSimulation } from '../testing/fake-alpaca.ts';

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
    await expect(broker.placeSingle({ ref: 'big', symbol: 'AAPL', action: 'BUY', orderType: 'LMT', price: last, qty: big })).rejects.toThrow(/ne couvre pas la marge initiale/);
    expect(broker.account().orders).toEqual([]);
    // Within it: placed. A second one, the first still waiting, is counted with it.
    const half = Math.floor(SIM_CASH_USD / last);
    await broker.placeSingle({ ref: 'half', symbol: 'AAPL', action: 'BUY', orderType: 'LMT', price: last, qty: half });
    await expect(broker.placeSingle({ ref: 'again', symbol: 'AAPL', action: 'BUY', orderType: 'LMT', price: last, qty: half + 2 })).rejects.toThrow(/marge initiale/);
    broker.close();
  });

  it('sells short, the proceeds in cash and 30 % of the short to keep, against a quarter of a long', async () => {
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
    await expect(broker.placeSingle({ ref: 'more', symbol: 'MSFT', action: 'BUY', orderType: 'LMT', price: 400, qty: 1 })).rejects.toThrow(/marge initiale/);
    await broker.placeSingle({ ref: 'less', symbol: 'AAPL', action: 'SELL', orderType: 'LMT', price: 151, qty: 200 });
    expect(broker.account().orders.map((o) => o.symbol)).toEqual(['AAPL']);
    broker.close();
  });
});
