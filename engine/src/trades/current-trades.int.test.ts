import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { seedDemo } from '../../../scripts/showcase/seed.ts';
import { FakeGateway, POSITIONS } from '../testing/fake-gateway.ts';
import { createCoachingStore } from '../coaching/coaching-store.ts';
import { openDatabase } from '../db/database.ts';
import { createDecisionStore } from '../trading/decision-store.ts';
import { createExecutionStore } from './execution-store.ts';
import { currentTrades } from './current-trades.ts';
import { createTradeTagStore } from './trade-tags.ts';

it("shows the showcase's open trades as the simulated broker holds them, its closed trades whole", () => {
  const dir = mkdtempSync(join(tmpdir(), 'flight-desk-seed-'));
  try {
    const path = join(dir, 'desk.db');
    seedDemo(path);
    const db = openDatabase(path);
    const trades = currentTrades(createExecutionStore(db), new FakeGateway({ tickMs: 0 }), createDecisionStore(db), createCoachingStore(db), createTradeTagStore(db));
    db.close();

    const open = trades.filter((trade) => trade.closedAt === null).map((trade) => [trade.symbol, trade.side, trade.qty, trade.entryPrice]);
    expect(open.toSorted()).toEqual(POSITIONS.map((p) => [p.symbol, p.qty > 0 ? 'LONG' : 'SHORT', Math.abs(p.qty), p.avgCost]).toSorted());
    expect(trades.filter((trade) => trade.entryPrice === null)).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
