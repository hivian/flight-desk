import { describe, expect, it } from 'vitest';
import { API } from '../../../shared/api.ts';
import type { ScanRow, WatchlistsState } from '../../../shared/schemas.ts';
import { openDatabase } from '../db/database.ts';
import { createDesk } from '../desk.ts';
import { buildServer } from '../server.ts';
import { ScriptedBroker, SIMULATED_NOW } from '../test-fixtures.ts';

describe('the scanner routes', () => {
  it("ranks the simulated market's stocks, and follows one of them for its chart without a list", async () => {
    const app = buildServer({ ...createDesk(openDatabase(':memory:'), new ScriptedBroker(), () => SIMULATED_NOW), allowedHosts: new Set(['localhost']), logger: false });
    try {
      const scanned = await app.inject(`${API.scanner}?scan=TOP_PERC_GAIN&market=US`);
      expect(scanned.statusCode).toBe(200);
      const rows = scanned.json<ScanRow[]>();
      // The US stocks of the simulated market, ranked from 1; no future, index nor cryptocurrency.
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
});
