import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WatchItem } from '../../../shared/schemas.ts';
import { fakeSimulation, startFakeAlpaca, type FakeAlpaca } from './fake-alpaca.ts';
import { priceOf } from './generated-market.ts';

// Friday 18 Dec. 2026, 11:02 in New York.
const NOW = Date.parse('2026-12-18T16:02:00Z');
const AAPL: WatchItem = { symbol: 'AAPL', currency: 'USD', primaryExchange: 'NASDAQ' };
const AIR: WatchItem = { symbol: 'AIR', currency: 'EUR', primaryExchange: 'SBF' };

describe('the fake Alpaca', () => {
  let served: FakeAlpaca | null = null;
  afterEach(async () => {
    vi.useRealTimers();
    await served?.close();
    served = null;
  });

  it('opens the Simulation on generated US prices, a Paris stock unpriced, and fills an order on a trade it prints', async () => {
    const { broker, alpaca } = await fakeSimulation({ now: () => NOW, follow: [AAPL, AIR] });
    expect(broker.instruments().map((i) => [i.symbol, i.quotes])).toEqual([['AAPL', 'alpaca'], ['AIR', 'unavailable']]);
    expect(broker.quote('AAPL')).toMatchObject({ last: priceOf('AAPL') });
    // A year of daily bars, oldest first, ending on the last price; the regular session's minutes.
    const daily = await broker.bars('AAPL', '1D');
    expect(daily.length).toBeGreaterThan(200);
    expect(daily.at(-1)!.close).toBe(priceOf('AAPL'));
    expect(daily.every((bar, i) => i === 0 || bar.time > daily[i - 1]!.time)).toBe(true);
    expect((await broker.bars('AAPL', '5m')).length).toBeGreaterThan(0);
    // The screener ranks its US stocks.
    const gainers = await broker.scan('TOP_PERC_GAIN', 'US');
    expect(gainers.length).toBeGreaterThan(0);
    expect(gainers.every((row) => row.currency === 'USD')).toBe(true);

    await vi.waitFor(() => expect(broker.account().feed).toMatchObject({ state: 'live' }));
    await broker.placeSingle({ ref: 'buy', symbol: 'AAPL', action: 'BUY', qty: 10, orderType: 'LMT', price: 180 });
    alpaca.trade('AAPL', 179.5);
    await vi.waitFor(async () => expect(await broker.executions()).toMatchObject([{ symbol: 'AAPL', qty: 10, price: 179.5 }]));
    broker.close();
  });

  it('serves the same market on a port, for an engine of its own', async () => {
    served = await startFakeAlpaca({ now: () => NOW });
    const snapshot = (await (await fetch(`${served.url}/v2/stocks/snapshots?symbols=AAPL,NQ1!&feed=delayed_sip`)).json()) as Record<string, { latestTrade: { p: number } }>;
    expect(Object.keys(snapshot)).toEqual(['AAPL']);
    expect(snapshot.AAPL!.latestTrade.p).toBe(priceOf('AAPL'));
    expect((await fetch(`${served.url}/v2/nowhere`)).status).toBe(404);
  });
});
