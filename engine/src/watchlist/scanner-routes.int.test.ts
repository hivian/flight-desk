import { describe, expect, it } from 'vitest';
import { API } from '../../../shared/api.ts';
import type { ScanRow, WatchlistsState } from '../../../shared/schemas.ts';
import { openDatabase } from '../db/database.ts';
import { createDesk } from '../desk.ts';
import { buildServer } from '../server.ts';
import { ScriptedBroker, SIMULATED_NOW } from '../test-fixtures.ts';
import { fakeSimulation } from '../testing/fake-alpaca.ts';
import { US_SYMBOLS } from '../testing/generated-market.ts';

describe('the scanner routes', () => {
  it("ranks an IBKR account's stocks by its scanner, and follows one of them for its chart without a list", async () => {
    const app = buildServer({ ...createDesk(openDatabase(':memory:'), new ScriptedBroker(), () => SIMULATED_NOW), allowedHosts: new Set(['localhost']), logger: false });
    try {
      const scanned = await app.inject(`${API.scanner}?scan=TOP_PERC_GAIN&market=US`);
      expect(scanned.statusCode).toBe(200);
      const rows = scanned.json<ScanRow[]>();
      // The double's US stocks, ranked from 1; no future, index nor cryptocurrency.
      expect(rows.map((row) => row.symbol).sort()).toEqual(['AAPL', 'AMZN', 'META', 'MSFT', 'NVDA', 'TSLA']);
      expect(rows.map((row) => row.rank)).toEqual([1, 2, 3, 4, 5, 6]);
      expect(rows.find((row) => row.symbol === 'TSLA')).toEqual(expect.objectContaining({ name: 'Tesla', currency: 'USD', exchange: 'NASDAQ' }));
      const losers = (await app.inject(`${API.scanner}?scan=TOP_PERC_LOSE&market=US`)).json<ScanRow[]>();
      expect(losers.map((row) => row.symbol)).toEqual(rows.map((row) => row.symbol).reverse());
      expect((await app.inject(`${API.scanner}?scan=MOST_ACTIVE&market=XETRA`)).json()).toEqual([]);
      expect((await app.inject(`${API.scanner}?scan=MOST_ACTIVE&market=TOKYO`)).statusCode).toBe(400);

      const follow = (symbol: string) => app.inject({ method: 'POST', url: `${API.scanner}/follow`, payload: { symbol } });
      const followed = await follow('TSLA');
      expect(followed.statusCode).toBe(200);
      const state = followed.json<WatchlistsState>();
      expect(state.instruments.map((i) => i.symbol)).toContain('TSLA');
      expect(state.watchlists.flatMap((list) => list.symbols)).not.toContain('TSLA');
      // Only a stock a scan found.
      expect((await follow('BNP')).statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });

  it("ranks the Simulation's stocks by Alpaca's screener, US only, and follows one at its price", async () => {
    // TSLA in the trader's lists, as IBKR listed it.
    const { broker } = await fakeSimulation({ now: () => SIMULATED_NOW, follow: [{ symbol: 'TSLA', currency: 'USD', primaryExchange: 'NASDAQ' }] });
    const app = buildServer({ ...createDesk(openDatabase(':memory:'), broker, () => SIMULATED_NOW), allowedHosts: new Set(['localhost']), logger: false });
    try {
      const gainers = (await app.inject(`${API.scanner}?scan=TOP_PERC_GAIN&market=US`)).json<ScanRow[]>();
      const losers = (await app.inject(`${API.scanner}?scan=TOP_PERC_LOSE&market=US`)).json<ScanRow[]>();
      expect([...gainers, ...losers].map((row) => row.symbol).sort()).toEqual([...US_SYMBOLS].sort());
      expect(gainers[0]).toMatchObject({ rank: 1, currency: 'USD' });
      // A stock followed keeps its listing in the scan, the others are on Alpaca's SMART: adding TSLA from the scan is
      // no second listing of it.
      const rows = [...gainers, ...losers];
      expect(rows.find((row) => row.symbol === 'TSLA')).toMatchObject({ exchange: 'NASDAQ' });
      expect(rows.find((row) => row.symbol === 'AAPL')).toMatchObject({ exchange: 'SMART' });
      expect((await app.inject(`${API.scanner}?scan=TOP_PERC_GAIN&market=PARIS`)).json()).toEqual([]);
      const followed = await app.inject({ method: 'POST', url: `${API.scanner}/follow`, payload: { symbol: gainers[0]!.symbol } });
      expect(followed.json<WatchlistsState>().instruments.find((i) => i.symbol === gainers[0]!.symbol)).toMatchObject({ quotes: 'alpaca' });
    } finally {
      await app.close();
      broker.close();
    }
  });
});
