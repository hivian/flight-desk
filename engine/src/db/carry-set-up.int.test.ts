import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createExecutionStore } from '../trades/execution-store.ts';
import { createLimitStore, DEFAULT_LIMIT_CONFIG } from '../trading/limit-store.ts';
import { createWatchlistStore } from '../watchlist/watchlists-store.ts';
import { carrySetUp } from './carry-set-up.ts';
import { openDatabase } from './database.ts';

describe('carrySetUp', () => {
  it("gives a new account the other's Hermes link, and none of its trades, its limits nor its lists (common to both)", () => {
    const dir = mkdtempSync(join(tmpdir(), 'carry-'));
    const paperPath = join(dir, 'desk.db');
    const paper = openDatabase(paperPath);
    createWatchlistStore(paper).seed('Liste principale', [{ symbol: 'TTE', currency: 'EUR', primaryExchange: 'SBF' }]);
    paper.prepare("INSERT INTO desk_setting (key, value_json) VALUES ('hermes', '{}'), ('flex', '{}')").run();
    createExecutionStore(paper).record([
      { execId: 'x', permId: 1, orderRef: null, symbol: 'TTE', currency: 'EUR', side: 'BUY', qty: 1, price: 50, executedAt: 1, fxToBase: 1, commission: 1 },
    ]);
    // Loosened for tests on paper: the real money keeps the desk's own.
    createLimitStore(paper, DEFAULT_LIMIT_CONFIG).change({ kind: 'TRADE_RISK_PCT', value: 5, reason: 'Essais sur le démo' }, 1);
    paper.close();

    const live = openDatabase(join(dir, 'desk-live.db'));
    carrySetUp(live, paperPath);
    expect(createWatchlistStore(live).followed()).toEqual([]);
    expect(live.prepare('SELECT key FROM desk_setting').all()).toEqual([{ key: 'hermes' }]);
    expect(live.prepare('SELECT count(*) AS n FROM broker_execution').get()).toEqual({ n: 0 });
    expect(createLimitStore(live, DEFAULT_LIMIT_CONFIG).current().limits.TRADE_RISK_PCT).toBe(DEFAULT_LIMIT_CONFIG.limits.TRADE_RISK_PCT);
  });
});
