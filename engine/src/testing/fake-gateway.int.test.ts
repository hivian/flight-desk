import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Bar, BrokerAccount, Quote } from '../../../shared/schemas.ts';
import { FakeGateway } from './fake-gateway.ts';

// The Simulation account: prices that move each tick, bars that grow and open anew, the account's P&L that drifts.
describe('simulated market', () => {
  afterEach(() => vi.useRealTimers());

  it('moves the prices of the stocks followed, grows the bar and opens the next one, and drifts the account', async () => {
    vi.useFakeTimers();
    const at = { now: Date.UTC(2026, 10, 13, 14, 0) };
    const gateway = new FakeGateway({ now: () => at.now, tickMs: 1000, simulated: true });
    await gateway.bars('AIR', '1m');
    const bars: Bar[] = [];
    const quotes: Quote[] = [];
    const accounts: BrokerAccount[] = [];
    const stops = [gateway.onBar('AIR', '1m', (bar) => bars.push(bar)), gateway.onQuote((q) => quotes.push(q)), gateway.onAccount((a) => accounts.push(a))];
    const before = gateway.lastPrice('AIR');

    for (let tick = 0; tick < 5; tick++) {
      at.now += 1000;
      vi.advanceTimersByTime(1000);
    }
    expect(bars).toHaveLength(5);
    expect(bars.every((bar) => bar.high >= bar.close && bar.low <= bar.close && bar.volume > 0)).toBe(true);
    expect(quotes.some((q) => q.symbol === 'AIR')).toBe(true);
    // Every fifth tick, the account moves.
    expect(accounts.length).toBeGreaterThanOrEqual(1);

    // A minute later, a new bar opens at the last close.
    const last = bars.at(-1)!;
    at.now += 60_000;
    vi.advanceTimersByTime(1000);
    const opened = bars.at(-1)!;
    expect(opened.time).toBeGreaterThan(last.time);
    expect(opened.open).toBe(last.close);
    expect(gateway.lastPrice('AIR')).not.toBeNull();
    expect(typeof before).toBe('number');
    for (const stop of stops) stop();
  });

  it('trails a stop behind the price once its entry fills, never back, and fills it where the price comes down to it', async () => {
    const gateway = new FakeGateway({ tickMs: 0, fills: true });
    await gateway.placeBracket({ ref: 'trail', symbol: 'AIR', side: 'LONG', orderType: 'LMT', entry: 150, stop: 147, target: 170, qty: 10, trail: { unit: 'amount', value: 3 } });
    const mine = (role: string) => gateway.account().orders.find((o) => o.symbol === 'AIR' && o.ownedByDesk && o.role === role);
    expect(mine('entry')).toMatchObject({ tif: 'DAY' });
    expect(mine('stop')).toMatchObject({ price: 147, tif: 'GTC', trail: { unit: 'amount', value: 3 } });
    // Its entry not filled yet, it waits.
    gateway.setPrice('AIR', 160);
    expect(mine('stop')?.price).toBe(147);
    gateway.setPrice('AIR', 150);
    gateway.setPrice('AIR', 155);
    expect(mine('stop')?.price).toBe(152);
    gateway.setPrice('AIR', 153);
    expect(mine('stop')?.price).toBe(152);
    gateway.setPrice('AIR', 151.9);
    expect(mine('stop')).toBeUndefined();
    expect((await gateway.executions()).at(-1)).toMatchObject({ side: 'SELL', qty: 10, price: 151.9, orderRef: 'trail' });

    // A short's stop alone, by a percent: down with the price.
    await gateway.placeSingle({ symbol: 'SAN', action: 'BUY', orderType: 'STP', price: 97, qty: 30, ref: 'trail-san', trail: { unit: 'percent', value: 2 } });
    gateway.setPrice('SAN', 90);
    expect(gateway.account().orders.find((o) => o.id.endsWith('SAN') && o.ownedByDesk)).toMatchObject({ price: 91.8, trail: { unit: 'percent', value: 2 } });
  });
});
