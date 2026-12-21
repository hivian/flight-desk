import { describe, expect, it } from 'vitest';
import { AccountWire } from '../../shared/schemas.ts';
import { FakeGateway } from './testing/fake-gateway.ts';
import { SIMULATED_NOW } from './test-fixtures.ts';

// The page reads the account through AccountWire: a field of a working order missing there never reaches it (the
// extended-hours flag and a stop limit's limit were dropped that way).
describe('the account on the wire', () => {
  it('keeps every field of a working order', async () => {
    const gateway = new FakeGateway({ now: () => SIMULATED_NOW, tickMs: 0 });
    await gateway.placeSingle({ symbol: 'AIR', action: 'SELL', orderType: 'STPLMT', price: 140, limitPrice: 139.5, qty: 10, ref: 'wire-1', outsideRth: true });
    const account = { ...gateway.account(), tradesToday: 0, observation: null };
    const mine = account.orders.filter((o) => o.ownedByDesk);
    expect(mine.some((o) => o.outsideRth === true && o.limitPrice === 139.5)).toBe(true);
    const read = AccountWire.parse(account);
    expect(read.orders).toEqual(account.orders);
  });
});
