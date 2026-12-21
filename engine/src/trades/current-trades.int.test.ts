import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { SHOWCASE_LIST, SHOWCASE_POSITIONS, seedDemo } from '../../../scripts/showcase/seed.ts';
import { fakeSimulation } from '../testing/fake-alpaca.ts';
import { createCoachingStore } from '../coaching/coaching-store.ts';
import { openDatabase } from '../db/database.ts';
import { createDecisionStore } from '../trading/decision-store.ts';
import { createExecutionStore } from './execution-store.ts';
import { currentTrades } from './current-trades.ts';
import { createTradeTagStore } from './trade-tags.ts';

it("shows the showcase's open trades as the Simulation holds them, its closed trades whole", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'flight-desk-seed-'));
  try {
    const path = join(dir, 'desk.db');
    seedDemo(path);
    const db = openDatabase(path);
    const { broker } = await fakeSimulation({ follow: SHOWCASE_LIST, journal: createExecutionStore(db).all() });
    const trades = currentTrades(createExecutionStore(db), broker, createDecisionStore(db), createCoachingStore(db), createTradeTagStore(db));
    broker.close();
    db.close();

    const open = trades.filter((trade) => trade.closedAt === null).map((trade) => [trade.symbol, trade.side, trade.qty, trade.entryPrice]);
    expect(open.toSorted()).toEqual(SHOWCASE_POSITIONS.map((p) => [p.symbol, p.qty > 0 ? 'LONG' : 'SHORT', Math.abs(p.qty), p.avgCost]).toSorted());
    expect(trades.filter((trade) => trade.entryPrice === null)).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
