import { describe, expect, it } from 'vitest';
import type { WorkingOrder } from '../../../shared/schemas.ts';
import { openDatabase } from '../db/database.ts';
import { ScriptedBroker } from '../test-fixtures.ts';
import { createDecisionStore } from './decision-store.ts';
import { OrderRefused, type PlacedOrder } from '../broker/gateway.ts';
import { cancelOrder, changeOrderPrice, changeOrderQty, closePosition, mergeOrders } from './order-changes.ts';

const order = (id: string, role: WorkingOrder['role'], ownedByDesk = true): WorkingOrder => ({
  id,
  symbol: 'AIR',
  action: role === 'entry' ? 'BUY' : 'SELL',
  role,
  price: 150,
  qty: 10,
  ownedByDesk,
  bracket: null,
});

describe('changeOrderPrice', () => {
  // A long of 30 AIR at 160: its stop in two orders at 150 (a pair's on ten, one alone on the twenty others), another
  // stop lower, and one placed from TWS at the same price.
  class LongInTranches extends ScriptedBroker {
    moved: [string, number][] = [];
    override account() {
      const account = super.account();
      return {
        ...account,
        positions: [{ ...account.positions.find((p) => p.symbol === 'AIR')!, qty: 30 }],
        orders: [{ ...order('pair-stop', 'stop'), bracket: 'oca-1' }, { ...order('pair-target', 'target'), price: 170, bracket: 'oca-1' }, { ...order('rest-stop', 'stop'), qty: 20 }, { ...order('low-stop', 'stop'), price: 140 }, order('tws-stop', 'stop', false)],
      };
    }
    override async changeOrderPrice(id: string, price: number): Promise<void> {
      this.moved.push([id, price]);
    }
  }

  it("moves the desk's other stops at the same price along with the one moved, and no other order", async () => {
    const gateway = new LongInTranches();
    const store = createDecisionStore(openDatabase(':memory:'));
    expect(await changeOrderPrice({ gateway, store, now: () => 1, lastPrice: () => 160 }, 'rest-stop', 148)).toEqual({ kind: 'done' });
    expect(gateway.moved).toEqual([['rest-stop', 148], ['pair-stop', 148]]);
    expect(store.changesSince(0)).toMatchObject([{ role: 'stop', change: 'price', error: null }, { role: 'stop', change: 'price', error: null }]);
  });
});

describe('changeOrderQty', () => {
  // A long of 30 AIR, its desk stop and target for the whole of it, and a stop placed from TWS.
  class LongWithBracket extends ScriptedBroker {
    changed: [string, number][] = [];
    override account() {
      const account = super.account();
      return {
        ...account,
        positions: [{ ...account.positions.find((p) => p.symbol === 'AIR')!, qty: 30 }],
        orders: [{ ...order('stop', 'stop'), qty: 30 }, { ...order('target', 'target'), qty: 30 }, order('waiting-entry', 'entry'), order('tws-stop', 'stop', false)],
      };
    }
    override async changeOrderQty(id: string, qty: number): Promise<void> {
      this.changed.push([id, qty]);
    }
    cancelled: string[] = [];
    override async cancelOrder(id: string): Promise<void> {
      this.cancelled.push(id);
    }
  }
  const setUp = () => {
    const gateway = new LongWithBracket();
    const store = createDecisionStore(openDatabase(':memory:'));
    return { gateway, store, deps: { gateway, store, now: () => 1 } };
  };

  it('cuts a target to part of the position, the stop left as it is, and writes it down', async () => {
    const { gateway, store, deps } = setUp();
    expect(await changeOrderQty(deps, 'target', 12)).toEqual({ kind: 'done' });
    expect(gateway.changed).toEqual([['target', 12]]);
    expect(store.changesSince(0)).toMatchObject([{ role: 'target', change: 'qty', error: null }]);
  });

  it('never goes past the position, nor touches an entry or an order placed elsewhere', async () => {
    const { gateway, deps } = setUp();
    expect(await changeOrderQty(deps, 'stop', 31)).toMatchObject({ kind: 'refused', reason: expect.stringMatching(/.* shares, more than the .* held: filled, the order would open a reverse position\./) });
    expect(await changeOrderQty(deps, 'waiting-entry', 5)).toMatchObject({ kind: 'refused' });
    expect(await changeOrderQty(deps, 'tws-stop', 5)).toEqual({ kind: 'not_owned' });
    expect(gateway.changed).toEqual([]);
  });

  it('cancels a stop the position needs, as the trader asks: no cancel is refused', async () => {
    const { gateway, deps } = setUp();
    expect(await cancelOrder(deps, 'stop')).toEqual({ kind: 'done' });
    expect(await cancelOrder(deps, 'target')).toEqual({ kind: 'done' });
    expect(gateway.cancelled).toEqual(['stop', 'target']);
  });
});

describe('mergeOrders', () => {
  // A long of 44 AIR under two desk stops of 22, and a target of 22.
  class TwoStops extends ScriptedBroker {
    done: string[] = [];
    override account() {
      const account = super.account();
      return {
        ...account,
        positions: [{ ...account.positions.find((p) => p.symbol === 'AIR')!, qty: 44 }],
        orders: [{ ...order('s1', 'stop'), qty: 22 }, { ...order('s2', 'stop'), qty: 22 }, { ...order('t1', 'target'), qty: 22 }],
      };
    }
    override async cancelOrder(id: string): Promise<void> {
      this.done.push(`cancel ${id}`);
    }
    override async changeOrderQty(id: string, qty: number): Promise<void> {
      this.done.push(`${id} -> ${qty}`);
    }
  }
  const setUp = () => {
    const gateway = new TwoStops();
    return { gateway, deps: { gateway, store: createDecisionStore(openDatabase(':memory:')), now: () => 1 } };
  };

  it('makes two stops of 22 one of 44: the one dropped goes first, the other takes its shares', async () => {
    const { gateway, deps } = setUp();
    expect(await mergeOrders(deps, 's1', 's2')).toEqual({ kind: 'done' });
    expect(gateway.done).toEqual(['cancel s1', 's2 -> 44']);
  });

  it('merges only alike orders of the desk, never past the position', async () => {
    const { gateway, deps } = setUp();
    expect(await mergeOrders(deps, 's1', 't1')).toMatchObject({ kind: 'refused' });
    expect(await mergeOrders(deps, 's1', 's1')).toMatchObject({ kind: 'refused' });
    expect(gateway.done).toEqual([]);
  });
});

describe('the refusals of a change', () => {
  // A long of 30 AIR, its desk stop and target, an entry waiting and a stop placed from TWS; each part of the account set
  // by the test.
  class Account extends ScriptedBroker {
    state = { connected: true, positionsKnown: true, held: 30, orders: [] as WorkingOrder[] };
    closing: 'ok' | 'refused' | 'error' = 'ok';
    failCancel = false;
    failChange = false;
    done: string[] = [];
    override account() {
      const account = super.account();
      return {
        ...account,
        connected: this.state.connected,
        positionsKnown: this.state.positionsKnown,
        positions: this.state.held === 0 ? [] : [{ ...account.positions.find((p) => p.symbol === 'AIR')!, qty: this.state.held }],
        orders: this.state.orders,
      };
    }
    override async cancelOrder(id: string): Promise<void> {
      if (this.failCancel) throw new Error('IBKR does not answer');
      this.done.push(`cancel ${id}`);
    }
    override async changeOrderQty(id: string, qty: number): Promise<void> {
      if (this.failChange) throw new OrderRefused('quantity refused');
      this.done.push(`${id} -> ${qty}`);
    }
    override async closePosition(symbol: string): Promise<PlacedOrder> {
      if (this.closing === 'refused') throw new OrderRefused('IBKR refuses the close');
      if (this.closing === 'error') throw new Error('connection lost');
      this.done.push(`close ${symbol}`);
      return { brokerOrderId: `close-${symbol}` };
    }
  }
  const setUp = (orders: WorkingOrder[] = [{ ...order('stop', 'stop'), qty: 30 }, { ...order('target', 'target'), qty: 30 }]) => {
    const gateway = new Account();
    gateway.state.orders = orders;
    return { gateway, deps: { gateway, store: createDecisionStore(openDatabase(':memory:')), now: () => 1, lastPrice: () => 150 } };
  };

  it("keeps an entry's quantity, a quantity past the position, and does nothing for the same one", async () => {
    const { gateway, deps } = setUp([{ ...order('stop', 'stop'), qty: 30 }, order('entry', 'entry')]);
    expect(await changeOrderQty(deps, 'entry', 5)).toMatchObject({ kind: 'refused', reason: expect.stringContaining('entry') });
    expect(await changeOrderQty(deps, 'stop', 31)).toMatchObject({ kind: 'refused', reason: expect.stringContaining('more than the 30') });
    expect(await changeOrderQty(deps, 'stop', 30)).toEqual({ kind: 'done' });
    gateway.state.positionsKnown = false;
    expect(await changeOrderQty(deps, 'stop', 10)).toMatchObject({ kind: 'refused' });
    gateway.state.positionsKnown = true;
    gateway.state.held = 0;
    expect(await changeOrderQty(deps, 'stop', 10)).toMatchObject({ kind: 'refused', reason: expect.stringContaining('No AIR position') });
    expect(gateway.done).toEqual([]);
  });

  it('merges neither an unknown order, nor one placed elsewhere, nor past the position, and says what a failure left', async () => {
    const stops = [{ ...order('s1', 'stop'), qty: 20 }, { ...order('s2', 'stop'), qty: 20 }, order('tws', 'stop', false)];
    const { gateway, deps } = setUp(stops);
    expect(await mergeOrders(deps, 'nope', 's2')).toEqual({ kind: 'unknown_order' });
    expect(await mergeOrders(deps, 's1', 'nope')).toEqual({ kind: 'unknown_order' });
    expect(await mergeOrders(deps, 'tws', 's2')).toEqual({ kind: 'not_owned' });
    expect(await mergeOrders(deps, 's1', 's2')).toMatchObject({ kind: 'refused', reason: expect.stringContaining('40 shares') });
    gateway.state.held = 40;
    gateway.failCancel = true;
    expect(await mergeOrders(deps, 's1', 's2')).toMatchObject({ kind: 'broker_error' });
    gateway.failCancel = false;
    gateway.failChange = true;
    const half = await mergeOrders(deps, 's1', 's2');
    expect(half).toMatchObject({ kind: 'broker_error', reason: expect.stringContaining('cancelled') });
    expect(gateway.done).toEqual(['cancel s1']);
  });

  it('closes a position at the market only connected, with a real-time price, no entry waiting and no order from elsewhere', async () => {
    const { gateway, deps } = setUp();
    gateway.state.connected = false;
    expect(await closePosition(deps, 'AIR')).toMatchObject({ kind: 'refused', reason: expect.stringContaining('disconnected') });
    gateway.state.connected = true;
    gateway.state.positionsKnown = false;
    expect(await closePosition(deps, 'AIR')).toMatchObject({ kind: 'refused' });
    gateway.state.positionsKnown = true;
    expect(await closePosition(deps, 'TTE')).toMatchObject({ kind: 'refused', reason: expect.stringContaining('No open TTE position') });
    gateway.state.orders = [order('tws', 'stop', false)];
    expect(await closePosition(deps, 'AIR')).toMatchObject({ kind: 'refused', reason: expect.stringContaining('outside the desk') });
    gateway.state.orders = [order('entry', 'entry')];
    expect(await closePosition(deps, 'AIR')).toMatchObject({ kind: 'refused', reason: expect.stringContaining('still waiting') });
    gateway.state.orders = [];
    expect(await closePosition({ ...deps, lastPrice: () => null }, 'AIR')).toMatchObject({ kind: 'refused', reason: expect.stringContaining('real-time') });
    gateway.closing = 'refused';
    expect(await closePosition(deps, 'AIR')).toMatchObject({ kind: 'refused', reason: 'IBKR refuses the close' });
    gateway.closing = 'error';
    expect(await closePosition(deps, 'AIR')).toMatchObject({ kind: 'broker_error', reason: expect.stringContaining('connection lost') });
    gateway.closing = 'ok';
    expect(await closePosition(deps, 'AIR')).toMatchObject({ kind: 'done' });
    expect(gateway.done).toEqual(['close AIR']);
  });

  it('cancels nothing it does not own or know', async () => {
    const { deps } = setUp([order('tws', 'stop', false)]);
    expect(await cancelOrder(deps, 'tws')).toEqual({ kind: 'not_owned' });
    expect(await cancelOrder(deps, 'nope')).toEqual({ kind: 'unknown_order' });
  });
});
