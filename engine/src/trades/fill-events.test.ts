import { describe, expect, it } from 'vitest';
import { OrderRequest, type BrokerAccount } from '../../../shared/schemas.ts';
import type { BrokerExecution } from '../broker/gateway.ts';
import { airbusOrder } from '../test-fixtures.ts';
import { createPushFeed } from '../http.ts';
import { createRoleMemory, fillEvent, fillRole } from './fill-events.ts';

const fill = (side: BrokerExecution['side'], price: number): BrokerExecution => ({
  execId: 'x', permId: 7, orderRef: null, symbol: 'AIR', currency: 'EUR', side, qty: 10, price, executedAt: 1_000, fxToBase: 1, commission: 1,
});
// Long, stop 149, target 160.
const bracket = OrderRequest.parse(airbusOrder());

describe('fill events', () => {
  it('names what a fill did: the entry of its bracket, its stop or its target by the price, else the role its order had', () => {
    expect(fillRole(fill('BUY', 152), bracket, null)).toBe('entry');
    expect(fillRole(fill('SELL', 148.9), bracket, null)).toBe('stop');
    expect(fillRole(fill('SELL', 160), bracket, null)).toBe('target');
    expect(fillRole(fill('SELL', 155), undefined, 'target')).toBe('target');
    expect(fillRole(fill('SELL', 155), undefined, null)).toBeNull();
  });

  it('remembers the roles of the orders seen working, and tells each fill to every page', () => {
    const roles = createRoleMemory();
    roles.remember({ orders: [{ id: '7', role: 'stop' }] } as unknown as BrokerAccount);
    expect(roles.roleOf('7')).toBe('stop');
    expect(roles.roleOf('8')).toBeNull();
    const feed = createPushFeed();
    const got: unknown[] = [];
    const stop = feed.feed((event, data) => got.push([event, data]));
    const event = fillEvent(fill('SELL', 148.9), 'stop');
    feed.push('fill', event);
    stop();
    feed.push('fill', event);
    expect(got).toEqual([['fill', { at: 1_000, symbol: 'AIR', currency: 'EUR', action: 'SELL', qty: 10, price: 148.9, role: 'stop' }]]);
  });
});
