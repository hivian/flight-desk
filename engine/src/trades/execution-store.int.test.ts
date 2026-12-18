import { describe, expect, it } from 'vitest';
import type { BrokerExecution } from '../broker/gateway.ts';
import { openDatabase } from '../db/database.ts';
import { createExecutionStore } from './execution-store.ts';

const execution: BrokerExecution = {
  execId: '0000aaaa.00000001.01.01',
  permId: 456_763_008,
  orderRef: 'fill-trial',
  symbol: 'TTE',
  currency: 'EUR',
  side: 'BUY',
  qty: 1,
  price: 83.57,
  executedAt: Date.UTC(2026, 10, 3, 9, 54, 31),
  fxToBase: 1,
  commission: null,
};

describe('execution store', () => {
  it('writes each fill once and its commission once the broker reports it', () => {
    const db = openDatabase(':memory:');
    const store = createExecutionStore(db);

    expect(store.record([execution])).toEqual([execution]);
    expect(store.record([{ ...execution, commission: 3 }])).toEqual([]);
    expect(store.all()).toEqual([{ ...execution, commission: 3 }]);
    expect(() => db.prepare('UPDATE broker_execution SET price = 1').run()).toThrow('insert-only');
    expect(() => db.prepare('DELETE FROM broker_commission').run()).toThrow('insert-only');
  });

  it('writes a fill in any currency the desk trades, its commission with it', () => {
    const store = createExecutionStore(openDatabase(':memory:'));
    const hongKong: BrokerExecution = { ...execution, execId: '0000aaaa.00000001.02.01', symbol: '1810', currency: 'HKD', qty: 200, price: 42.5, fxToBase: 0.11, commission: 2.1 };
    expect(store.record([hongKong, { ...execution, commission: 1 }])).toEqual([hongKong, { ...execution, commission: 1 }]);
    expect(store.all().map((e) => [e.currency, e.commission])).toEqual([[ 'EUR', 1 ], [ 'HKD', 2.1 ]]);
  });
});
