import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { ConnectionState, IBApiNext } from '@stoqey/ib';
import { filter, firstValueFrom, timeout } from 'rxjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { roundToTick, tickRule } from '../../../shared/risk.ts';
import { type Instrument, type Quote, type OrderPlaced, type OrderRequest } from '../../../shared/schemas.ts';
import { API } from '../../../shared/api.ts';
import { openDatabase, type Db } from '../db/database.ts';
import { buildServer } from '../server.ts';
import { shownOn } from '../test-fixtures.ts';
import { createDesk } from '../desk.ts';
import { OrderRefused, type BracketOrder } from './gateway.ts';
import { IbkrGateway } from './ibkr-gateway.ts';

// Real orders on the IBKR paper account: `npm run test:paper`, with IB Gateway (paper) on IBKR_HOST:IBKR_PORT.
// Entries sit far below the market so nothing fills, on a stock whose market is open; every order is cancelled at the end.
const RUN = process.env.IBKR_PAPER_TESTS === '1';
const GATEWAY = { host: process.env.IBKR_HOST ?? '127.0.0.1', port: Number(process.env.IBKR_PORT ?? 4002) };
// Client ids of their own: the suite never takes over the engine's session, and IBKR lets a client cancel only its own orders.
const SUITE_CLIENT = 41;
const INSPECTOR_CLIENT = 42;
const STOCK = { symbol: process.env.PAPER_TEST_SYMBOL ?? 'TTE', currency: 'EUR', primaryExchange: 'SBF' } as const;
const FAR_BELOW = { entry: 0.7, stop: 0.65, target: 0.9 };
const CONNECT_MS = 30_000;
const TEST_MS = 90_000;
const SETTLE_MS = 15_000;
const POLL_MS = 250;
const CLIENT_RELEASE_MS = 1_000;

async function connectRaw(clientId: number): Promise<IBApiNext> {
  const ib = new IBApiNext(GATEWAY);
  ib.connect(clientId);
  await firstValueFrom(ib.connectionState.pipe(filter((state) => state === ConnectionState.Connected), timeout(CONNECT_MS)));
  return ib;
}

async function eventually<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  const deadline = Date.now() + SETTLE_MS;
  for (;;) {
    const value = await read();
    if (done(value) || Date.now() > deadline) return value;
    await sleep(POLL_MS);
  }
}

describe.skipIf(!RUN)('IbkrGateway on the paper account', { timeout: TEST_MS }, () => {
  let gateway: IbkrGateway;
  let inspector: IBApiNext;
  let instrument: Instrument;
  let lastPrice: number;
  // Other clients' orders reach the inspector with client id 0: recognise the suite's orders by their reference.
  const refs = new Set<string>();

  const connect = () =>
    IbkrGateway.connect({ ...GATEWAY, clientId: SUITE_CLIENT, watchlist: [STOCK] });

  // What IBKR holds for a reference, as any client sees it: legs of every client, with their status.
  const legs = async (ref: string) =>
    (await inspector.getAllOpenOrders())
      .filter((open) => open.order.orderRef === ref)
      .map((open) => ({
        type: String(open.order.orderType),
        action: String(open.order.action),
        price: open.order.orderType === 'STP' ? open.order.auxPrice : open.order.lmtPrice,
        status: String(open.orderState.status),
      }))
      .sort((a, b) => (a.price ?? 0) - (b.price ?? 0));
  const legsOnceSettled = (ref: string, count: number) => eventually(() => legs(ref), (found) => found.length === count);

  const onTick = (factor: number) => roundToTick(lastPrice * factor, tickRule(instrument)(lastPrice * factor));
  const bracket = (overrides: Partial<BracketOrder> = {}): BracketOrder => ({
    symbol: STOCK.symbol,
    side: 'LONG',
    orderType: 'LMT',
    qty: 1,
    entry: onTick(FAR_BELOW.entry),
    stop: onTick(FAR_BELOW.stop),
    target: onTick(FAR_BELOW.target),
    ref: track(`paper-test-${randomUUID()}`),
    ...overrides,
  });
  const track = (ref: string) => {
    refs.add(ref);
    return ref;
  };

  beforeAll(async () => {
    gateway = await connect();
    // Never run this suite against real money.
    if (gateway.account().mode !== 'paper') {
      gateway.close();
      throw new Error('Live account detected: this suite places orders on a paper account only.');
    }
    inspector = await connectRaw(INSPECTOR_CLIENT);
    instrument = gateway.instruments()[0]!;
    lastPrice = (await gateway.bars(STOCK.symbol, '1D')).at(-1)!.close;
  }, CONNECT_MS * 2);

  afterAll(async () => {
    gateway?.close();
    await sleep(CLIENT_RELEASE_MS);
    const cleaner = await connectRaw(SUITE_CLIENT);
    for (const open of await cleaner.getAllOpenOrders()) {
      if (open.order.clientId === SUITE_CLIENT) cleaner.cancelOrder(open.orderId);
    }
    // Watch from the inspector: IBKR answers each cancel with an error carrying the order id, which IBApiNext hands to
    // whichever of the canceller's own requests shares that number.
    const mine = async () => (await inspector.getAllOpenOrders()).filter((open) => refs.has(open.order.orderRef ?? ''));
    const left = await eventually(mine, (orders) => orders.length === 0);
    cleaner.disconnect();
    inspector.disconnect();
    expect(left).toEqual([]);
  }, CONNECT_MS * 2);

  it('prices a US stock, market open or shut', async () => {
    // Its real-time line gives no last price with the market shut: the daily bars stand in for it.
    const us = { symbol: 'AAPL', currency: 'USD', primaryExchange: 'NASDAQ' } as const;
    const quote = new Promise<Quote>((resolve) => {
      const stop = gateway.onQuote((q) => {
        if (q.symbol !== us.symbol) return;
        stop();
        resolve(q);
      });
    });
    await gateway.follow(us);
    expect((await quote).last).toBeGreaterThan(0);
    gateway.unfollow(us.symbol);
  });

  it('places a bracket and the account reads back its entry, stop and target', async () => {
    const order = bracket();
    const placed = await gateway.placeBracket(order);

    expect(placed.brokerOrderId).toMatch(/^\d+$/);
    expect(await legsOnceSettled(order.ref, 3)).toEqual([
      { type: 'STP', action: 'SELL', price: order.stop, status: 'PreSubmitted' },
      // Working at IBKR: Submitted, or PreSubmitted while IBKR holds it on its side.
      { type: 'LMT', action: 'BUY', price: order.entry, status: expect.stringMatching(/^(Pre)?Submitted$/) },
      { type: 'LMT', action: 'SELL', price: order.target, status: 'PreSubmitted' },
    ]);
    const roles = await eventually(
      async () => gateway.account().orders.filter((o) => o.symbol === STOCK.symbol && o.qty === order.qty),
      (orders) => (['entry', 'stop', 'target'] as const).every((role) => orders.some((o) => o.role === role && o.price === order[role])),
    );
    expect(roles.map((o) => o.role)).toEqual(expect.arrayContaining(['entry', 'stop', 'target']));
  });

  it('answers a second send of the same reference with the first order, without placing another', async () => {
    const order = bracket();
    const first = await gateway.placeBracket(order);
    const again = await gateway.placeBracket(order);

    expect(again).toEqual(first);
    expect(await legsOnceSettled(order.ref, 3)).toHaveLength(3);
  });

  it('places one bracket when a resend races its first attempt', async () => {
    const order = bracket();
    const [first, resend] = await Promise.all([gateway.placeBracket(order), gateway.placeBracket(order)]);

    expect(resend).toEqual(first);
    await sleep(SETTLE_MS / 3);
    expect(await legs(order.ref)).toHaveLength(3);
  });

  it('places two different brackets sent at the same time', async () => {
    const [a, b] = [bracket(), bracket()];
    const [placedA, placedB] = await Promise.all([gateway.placeBracket(a), gateway.placeBracket(b)]);

    expect(placedA.brokerOrderId).not.toBe(placedB.brokerOrderId);
    expect(await legsOnceSettled(a.ref, 3)).toHaveLength(3);
    expect(await legsOnceSettled(b.ref, 3)).toHaveLength(3);
  });

  it('places a stop entry above the market', async () => {
    const order = bracket({ orderType: 'STP', entry: onTick(1.3), stop: onTick(1.25), target: onTick(1.5) });
    await gateway.placeBracket(order);

    expect((await legsOnceSettled(order.ref, 3)).find((leg) => leg.action === 'BUY')).toMatchObject({ type: 'STP', price: order.entry });
  });

  it('reports a leg IBKR refuses and leaves nothing behind', async () => {
    const tick = tickRule(instrument)(lastPrice);
    const order = bracket({ stop: onTick(FAR_BELOW.stop) + tick / 2 });

    await expect(gateway.placeBracket(order)).rejects.toThrow(OrderRefused);
    await sleep(SETTLE_MS / 3);
    expect(await legs(order.ref)).toEqual([]);
  });

  it('refuses a bracket past the margin for good, and a resend of it again: never taken for placed', async () => {
    // Some hundred million euros of the stock: past any paper account's buying power.
    const order = bracket({ qty: 2_000_000 });
    await expect(gateway.placeBracket(order)).rejects.toThrow(OrderRefused);
    // IBKR lists the refused legs a while, dead: a resend finds no order there, and is refused in turn.
    await expect(gateway.placeBracket(order)).rejects.toThrow(OrderRefused);
    expect((await legs(order.ref)).filter((leg) => !['Cancelled', 'ApiCancelled', 'Inactive'].includes(leg.status))).toEqual([]);
  });

  it('places a stop and a target as one OCA pair with no parent, both transmitted, and cancels them', async () => {
    // A buyback pair, as on a short: the stop far above the market, the target far below, neither can fill.
    const ref = track(`paper-test-${randomUUID()}`);
    const pair = { symbol: STOCK.symbol, action: 'BUY' as const, qty: 1, stop: onTick(1.6), target: onTick(FAR_BELOW.target), ref };
    const placed = await gateway.placeExitPair(pair);
    expect(placed.brokerOrderId).toMatch(/^\d+$/);
    expect(await legsOnceSettled(ref, 2)).toEqual([
      { type: 'LMT', action: 'BUY', price: pair.target, status: expect.stringMatching(/^(Pre)?Submitted$/) },
      { type: 'STP', action: 'BUY', price: pair.stop, status: expect.stringMatching(/^(Pre)?Submitted$/) },
    ]);
    const raw = (await inspector.getAllOpenOrders()).filter((open) => open.order.orderRef === ref);
    expect(new Set(raw.map((open) => open.order.ocaGroup))).toEqual(new Set([`oca-${ref}`]));
    expect(raw.every((open) => !open.order.parentId)).toBe(true);
    // The stop, far above the market, is this test's alone (the other tests' targets sit at the pair's target price).
    const stop = await eventually(
      async () => gateway.account().orders.find((o) => o.ownedByDesk && o.price === pair.stop),
      (found) => found !== undefined,
    );
    expect(stop).toMatchObject({ role: 'stop', qty: 1 });
    // One leg cancelled takes the other with it: IBKR cancels the whole OCA group.
    await gateway.cancelOrder(stop!.id);
    expect(await eventually(() => legs(ref), (found) => found.length === 0)).toEqual([]);
  });

  it('keeps the OCA group of a stop moved after a reconnection, and its account', async () => {
    const order = bracket({ entry: onTick(0.66), stop: onTick(0.61), target: onTick(0.86) });
    await gateway.placeBracket(order);
    gateway.close();
    await sleep(CLIENT_RELEASE_MS);
    gateway = await connect();
    // Read back after the restart: the children name their bracket by their OCA group alone.
    const stop = await eventually(
      async () => gateway.account().orders.find((o) => o.ownedByDesk && o.role === 'stop' && o.price === order.stop),
      (found) => found !== undefined,
    );
    await gateway.changeOrderPrice(stop!.id, onTick(0.6));
    const raw = await eventually(
      async () => (await inspector.getAllOpenOrders()).filter((open) => open.order.orderRef === order.ref),
      (found) => found.some((open) => open.order.orderType === 'STP' && open.order.auxPrice === onTick(0.6)),
    );
    const children = raw.filter((open) => open.order.orderType === 'STP' || open.order.lmtPrice === order.target);
    expect(children).toHaveLength(2);
    expect(new Set(children.map((open) => open.order.ocaGroup)).size).toBe(1);
    expect(children[0]!.order.ocaGroup).toBeTruthy();
    expect(new Set(raw.map((open) => open.order.account))).toEqual(new Set([gateway.accountId()]));
  });

  it('moves the stop of a bracket, then cancels the bracket with its stop and target', async () => {
    // Prices of its own: the brackets of the other tests stay open until the end.
    const order = bracket({ entry: onTick(0.69), stop: onTick(0.64), target: onTick(0.89) });
    await gateway.placeBracket(order);
    const deskLeg = (role: 'entry' | 'stop', price: number) =>
      eventually(
        async () => gateway.account().orders.find((o) => o.ownedByDesk && o.role === role && o.price === price),
        (found) => found !== undefined,
      );
    const stop = (await deskLeg('stop', order.stop))!;
    const entry = (await deskLeg('entry', order.entry))!;

    const lowerStop = onTick(0.62);
    await gateway.changeOrderPrice(stop.id, lowerStop);
    expect((await legsOnceSettled(order.ref, 3)).find((leg) => leg.type === 'STP')?.price).toBe(lowerStop);

    await gateway.cancelOrder(entry.id);
    expect(await legsOnceSettled(order.ref, 0)).toEqual([]);
  });

  it('finds an order placed before a restart instead of placing it twice', async () => {
    const order = bracket();
    const before = await gateway.placeBracket(order);
    gateway.close();
    await sleep(CLIENT_RELEASE_MS);
    gateway = await connect();

    expect(await gateway.placeBracket(order)).toEqual(before);
    expect(await legsOnceSettled(order.ref, 3)).toHaveLength(3);
  });

  describe('through the engine', () => {
    let db: Db;
    let app: ReturnType<typeof buildServer>;

    beforeAll(() => {
      db = openDatabase(':memory:');
      app = buildServer({
        ...createDesk(db, gateway, Date.now),
        allowedHosts: new Set(['localhost']),
        logger: false,
      });
    });
    afterAll(() => app.close());

    const post = (payload: OrderRequest) => app.inject({ method: 'POST', url: API.orders, payload });
    const rows = (table: string) => db.prepare(`SELECT * FROM ${table}`).all();

    it('holds the order until its breached limits are acknowledged, places it once, then replays it', async () => {
      const { ref: _ref, ...plan } = bracket();
      const order: OrderRequest = {
        ...plan,
        mode: 'paper',
        clientOrderId: track(randomUUID()),
        decision: { thesis: 'The desk’s automatic test', invalidation: 'None, test order' },
      };

      const acknowledged = order;
      const placed = await post(acknowledged);
      expect(placed.statusCode, placed.body).toBe(200);
      expect(placed.json<OrderPlaced>()).toMatchObject({ replayed: false });

      const replay = await post(acknowledged);
      expect(replay.json<OrderPlaced>()).toMatchObject({ brokerOrderId: placed.json<OrderPlaced>().brokerOrderId, replayed: true });
      expect(rows('trade_decision')).toHaveLength(1);
      expect(rows('order_outcome')).toMatchObject([{ status: 'placed', broker_order_id: placed.json<OrderPlaced>().brokerOrderId }]);
      expect(await legsOnceSettled(order.clientOrderId, 3)).toHaveLength(3);
    });

    it('refuses a stop moved above the entry or a target under the stop, and lets a stop tighten', async () => {
      // Prices of its own: the legs are found by price among every bracket the suite still holds.
      const own = { entry: 0.69, stop: 0.64, target: 0.89 };
      const { ref: _ref, ...plan } = bracket({ entry: onTick(own.entry), stop: onTick(own.stop), target: onTick(own.target) });
      const order: OrderRequest = {
        ...plan,
        mode: 'paper',
        clientOrderId: track(randomUUID()),
        decision: { thesis: 'Automatic test of the guards', invalidation: 'None, test order' },
      };
      // Placed at the broker directly: the guards on its legs hold whatever the account's limits say.
      await gateway.placeBracket({ ...plan, ref: order.clientOrderId });
      await legsOnceSettled(order.clientOrderId, 3);
      const leg = async (role: 'stop' | 'target') =>
        (await eventually(async () => gateway.account().orders, (orders) => orders.some((o) => o.ownedByDesk && o.role === role && o.price === plan[role]))).find(
          (o) => o.ownedByDesk && o.role === role && o.price === plan[role],
        )!;
      const patch = async (role: 'stop' | 'target', price: number) =>
        app.inject({ method: 'PATCH', url: `${API.orders}/${(await leg(role)).id}`, headers: shownOn('paper'), payload: { price } });

      const aboveEntry = await patch('stop', onTick(own.entry * 1.01));
      expect(aboveEntry.statusCode).toBe(409);
      expect(aboveEntry.json<{ error: string }>().error).toMatch(/The stop must stay below the entry\./);
      const underStop = await patch('target', onTick(own.stop * 0.99));
      expect(underStop.statusCode).toBe(409);

      const tighter = onTick((own.stop + own.entry) / 2);
      expect((await patch('stop', tighter)).statusCode).toBe(204);
      const settled = await eventually(() => legs(order.clientOrderId), (found) => found.some((l) => l.type === 'STP' && l.price === tighter));
      expect(settled.some((l) => l.type === 'STP' && l.price === tighter)).toBe(true);
    });
  });
});
