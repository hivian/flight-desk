import { describe, expect, it } from 'vitest';
import { OrderRequest, type LimitConfig } from '../../../shared/schemas.ts';
import type { BracketOrder, BrokerGateway } from '../broker/gateway.ts';
import { IbkrDouble } from '../testing/ibkr-double.ts';
import { OrderRefused } from '../broker/gateway.ts';
import { DEFAULT_LIMIT_CONFIG } from './limit-store.ts';
import { openDatabase } from '../db/database.ts';
import { airbusOrder, ScriptedBroker, SimulationDouble } from '../test-fixtures.ts';
import { createDecisionStore, type DecisionStore } from './decision-store.ts';
import { placeOrder } from './place-order.ts';

type Failure = 'before' | 'after';

function brokerFailing(failures: Failure[]): BrokerGateway & { calls: BracketOrder[] } {
  const fake = new IbkrDouble({ tickMs: 0 });
  const calls: BracketOrder[] = [];
  return {
    instruments: () => fake.instruments(),
    searchSymbols: (query) => fake.searchSymbols(query),
    scan: (code, market) => fake.scan(code, market),
    follow: (item) => fake.follow(item),
    unfollow: (symbol) => fake.unfollow(symbol),
    account: () => fake.account(),
    bars: (...args) => fake.bars(...args),
    onBar: (...args) => fake.onBar(...args),
    onAccount: (listener) => fake.onAccount(listener),
    onQuote: (listener) => fake.onQuote(listener),
    executions: () => fake.executions(),
    cancelOrder: (id) => fake.cancelOrder(id),
    changeOrderPrice: (id, price) => fake.changeOrderPrice(id, price),
    changeOrderQty: (id, qty) => fake.changeOrderQty(id, qty),
    closePosition: (symbol) => fake.closePosition(symbol),
    placeSingle: (order) => fake.placeSingle(order),
    placeExitPair: (order) => fake.placeExitPair(order),
    placedUnder: (ref) => fake.placedUnder(ref),
    calls,
    async placeBracket(order) {
      calls.push(order);
      const failure = failures[calls.length - 1];
      if (failure === 'before') throw new Error('connection lost');
      const placed = await fake.placeBracket(order);
      if (failure === 'after') throw new Error('answer lost');
      return placed;
    },
  };
}

const deps = (gateway: BrokerGateway, store: DecisionStore, limitConfig: LimitConfig = DEFAULT_LIMIT_CONFIG) => ({
  gateway,
  store,
  limitConfig,
  now: () => Date.UTC(2026, 10, 2, 15, 0),
});

const withLimit = (kind: keyof LimitConfig['limits'], max: number): LimitConfig => ({
  ...DEFAULT_LIMIT_CONFIG,
  limits: { ...DEFAULT_LIMIT_CONFIG.limits, [kind]: max },
});

describe('placeOrder', () => {
  it('refuses any order on a continuous future, followed for its chart only', async () => {
    const gateway = brokerFailing([]);
    await gateway.follow({ symbol: 'NQ1!', currency: 'USD', primaryExchange: 'CME' });
    const store = createDecisionStore(openDatabase(':memory:'));
    const order = OrderRequest.parse(airbusOrder({ symbol: 'NQ1!', entry: 21_480, stop: 21_400, target: 21_640, qty: 1 }));

    expect(await placeOrder(deps(gateway, store), order)).toEqual({ kind: 'invalid', issue: 'CHART_ONLY', symbol: 'NQ1!' });
    expect(gateway.calls).toEqual([]);
  });

  it('asks for extended hours on a US stock only: an Airbus order goes without them', async () => {
    const gateway = brokerFailing([]);
    const store = createDecisionStore(openDatabase(':memory:'));
    expect(await placeOrder(deps(gateway, store), OrderRequest.parse(airbusOrder({ outsideRth: true })))).toMatchObject({ kind: 'placed' });
    expect(await placeOrder(deps(gateway, store), OrderRequest.parse(airbusOrder({ symbol: 'AAPL', entry: 186, stop: 183, target: 192, qty: 10, outsideRth: true })))).toMatchObject({ kind: 'placed' });
    expect(gateway.calls.map((call) => [call.symbol, call.outsideRth])).toEqual([['AIR', false], ['AAPL', true]]);
  });

  it('sends the entry’s time in force and a trailing stop as asked, its risk measured from the stop where it starts', async () => {
    const gateway = brokerFailing([]);
    const store = createDecisionStore(openDatabase(':memory:'));
    const risk = (placed: Awaited<ReturnType<typeof placeOrder>>) => (placed.kind === 'placed' ? placed.checks.find((c) => c.kind === 'TRADE_RISK_PCT')!.measured : Number.NaN);
    const plain = OrderRequest.parse(airbusOrder());
    const placedPlain = await placeOrder(deps(gateway, store), plain);
    const trail = { unit: 'amount', value: 3 } as const;
    const placedTrailing = await placeOrder(deps(gateway, store), OrderRequest.parse(airbusOrder({ tif: 'GTC', trail })));
    // Neither asked, nothing changes: the broker's defaults, and the decision written as before.
    expect(gateway.calls.map((call) => [call.tif, call.trail])).toEqual([[undefined, undefined], ['GTC', trail]]);
    expect(store.find(plain.clientOrderId)!.request).not.toMatch(/"tif"|"trail"/);
    // 40 shares from 152 down to 149, trailing or not.
    expect(risk(placedTrailing)).toBe(risk(placedPlain));
    expect(risk(placedPlain)).toBeCloseTo(((40 * 3) / 48_250) * 100);
    // An entry at the market goes for the day.
    expect(OrderRequest.safeParse(airbusOrder({ orderType: 'MKT', tif: 'GTC' })).success).toBe(false);
  });

  it('keeps the decision when the broker fails, then places it on retry under the same reference', async () => {
    const gateway = brokerFailing(['before']);
    const store = createDecisionStore(openDatabase(':memory:'));
    const order = OrderRequest.parse(airbusOrder());

    expect(await placeOrder(deps(gateway, store), order)).toMatchObject({ kind: 'broker_error', journalError: null });
    expect(JSON.parse(store.find(order.clientOrderId)!.request).decision.thesis).toBe('Weekly range breakout');
    expect(await placeOrder(deps(gateway, store), order)).toMatchObject({ kind: 'placed', replayed: false });
    expect(gateway.calls.map((call) => call.ref)).toEqual([order.clientOrderId, order.clientOrderId]);
  });

  it('retries an order whose response was lost without re-checking the limits it already counts against, the day lock neither', async () => {
    const gateway = brokerFailing(['after']);
    const store = createDecisionStore(openDatabase(':memory:'));
    const oneTradeADay = { ...withLimit('TRADES_PER_DAY', 1), dayLock: true };
    const order = OrderRequest.parse(airbusOrder());

    expect(await placeOrder(deps(gateway, store, oneTradeADay), order)).toMatchObject({ kind: 'broker_error' });
    expect(await placeOrder(deps(gateway, store, oneTradeADay), order)).toMatchObject({
      kind: 'placed',
      brokerOrderId: 'SIM-1-AIR',
    });
  });

  it("counts today's submissions against the daily trade limit", async () => {
    const gateway = brokerFailing([]);
    const store = createDecisionStore(openDatabase(':memory:'));
    const oneTradeADay = withLimit('TRADES_PER_DAY', 1);

    expect(await placeOrder(deps(gateway, store, oneTradeADay), OrderRequest.parse(airbusOrder()))).toMatchObject({ kind: 'placed' });
    // Small enough for the stock's share to stay under its limit with the first one waiting.
    expect(await placeOrder(deps(gateway, store, oneTradeADay), OrderRequest.parse(airbusOrder({ qty: 10 })))).toMatchObject({
      kind: 'placed',
      checks: expect.arrayContaining([expect.objectContaining({ kind: 'TRADES_PER_DAY', state: 'breached' })]),
    });
  });

  it('sends an order past twice the limit of a position: the limits only warn', async () => {
    const gateway = brokerFailing([]);
    const store = createDecisionStore(openDatabase(':memory:'));
    // 130 × 152 €: some 41 % of the capital in one stock, twice the 20 % limit.
    const huge = OrderRequest.parse(airbusOrder({ qty: 130 }));
    expect(await placeOrder(deps(gateway, store), huge)).toMatchObject({ kind: 'placed' });
    expect(gateway.calls).toHaveLength(1);
  });

  it('lets an order past a broken limit go during the observation, and keeps the breach with its decision', async () => {
    const gateway = brokerFailing([]);
    const store = createDecisionStore(openDatabase(':memory:'));
    const oneTradeADay = withLimit('TRADES_PER_DAY', 1);
    const observing = { ...deps(gateway, store, oneTradeADay), observing: () => ({ since: 0, until: Number.MAX_SAFE_INTEGER }) };
    await placeOrder(observing, OrderRequest.parse(airbusOrder()));
    const second = OrderRequest.parse(airbusOrder());

    expect(await placeOrder(observing, second)).toMatchObject({ kind: 'placed' });
    expect(store.find(second.clientOrderId)!.checks).toContainEqual(expect.objectContaining({ kind: 'TRADES_PER_DAY', state: 'breached' }));
  });

  it('refuses against the last price a crossed stop or a stop entry that would fill at once, and sends nothing', async () => {
    const broker = new ScriptedBroker();
    const store = createDecisionStore(openDatabase(':memory:'));
    const at = (last: number) => ({ ...deps(broker, store), lastPrice: () => last });

    expect(await placeOrder(at(148), OrderRequest.parse(airbusOrder()))).toMatchObject({ kind: 'market', refusal: { kind: 'STOP_CROSSED' } });
    expect(await placeOrder(at(153), OrderRequest.parse(airbusOrder({ orderType: 'STP' })))).toMatchObject({ kind: 'market' });
    expect(broker.calls).toEqual([]);
    expect(await placeOrder(at(150), OrderRequest.parse(airbusOrder({ orderType: 'STP' })))).toMatchObject({ kind: 'placed' });
  });

  it('refuses an order at the market or a stop entry without a live price, and lets a limit order go', async () => {
    const broker = new ScriptedBroker();
    const store = createDecisionStore(openDatabase(':memory:'));
    const noPrice = { ...deps(broker, store), lastPrice: () => null };
    expect(await placeOrder(noPrice, OrderRequest.parse(airbusOrder({ orderType: 'MKT' })))).toEqual({ kind: 'no_price', orderType: 'MKT' });
    expect(await placeOrder(noPrice, OrderRequest.parse(airbusOrder({ orderType: 'STP' })))).toEqual({ kind: 'no_price', orderType: 'STP' });
    // Quotes delayed by 15 minutes are no market price either.
    class DelayedBroker extends ScriptedBroker {
      override instruments() {
        return super.instruments().map((instrument) => ({ ...instrument, quotes: 'delayed' as const }));
      }
    }
    const delayed = new DelayedBroker();
    expect(await placeOrder({ ...deps(delayed, store), lastPrice: () => 150 }, OrderRequest.parse(airbusOrder({ orderType: 'MKT' })))).toMatchObject({ kind: 'no_price' });
    expect(broker.calls).toEqual([]);
    expect(await placeOrder(noPrice, OrderRequest.parse(airbusOrder()))).toMatchObject({ kind: 'placed' });
  });

  it('refuses a bracket against the shares held, which would reverse the position', async () => {
    const gateway = brokerFailing([]);
    const store = createDecisionStore(openDatabase(':memory:'));
    // The double's account is long 30 AIR: a short bracket on AIR goes against it.
    expect(await placeOrder(deps(gateway, store), OrderRequest.parse(airbusOrder({ side: 'SHORT', entry: 152, stop: 155, target: 144 })))).toMatchObject({ kind: 'invalid', issue: 'AGAINST_POSITION', held: 30 });
    expect(gateway.calls).toEqual([]);
  });

  it('refuses an order above the cap per order, whatever is acknowledged', async () => {
    const broker = new ScriptedBroker();
    const store = createDecisionStore(openDatabase(':memory:'));
    // 40 AIR at 152: 6 080 €.
    const order = OrderRequest.parse(airbusOrder({ acknowledgedBreaches: ['POSITION_PCT'] }));
    expect(await placeOrder({ ...deps(broker, store), maxOrderValue: 5_000 }, order)).toMatchObject({ kind: 'cap', cap: 5_000, currency: 'EUR', notional: 6_080 });
    expect(broker.calls).toEqual([]);
    expect(await placeOrder({ ...deps(broker, store), maxOrderValue: 10_000 }, OrderRequest.parse(airbusOrder()))).toMatchObject({ kind: 'placed' });
  });

  it('measures a market order from the last price, not from the plan', async () => {
    const broker = new ScriptedBroker();
    const store = createDecisionStore(openDatabase(':memory:'));
    // Planned at 152 with the stop at 149; the market has run to 158: 9 € a share at risk, not 3.
    const riskOf = async (orderType: 'MKT' | 'LMT') => {
      const result = await placeOrder({ ...deps(broker, store), lastPrice: () => 158 }, OrderRequest.parse(airbusOrder({ orderType })));
      return 'checks' in result ? result.checks.find((c) => c.kind === 'TRADE_RISK_PCT')!.measured : Number.NaN;
    };
    expect((await riskOf('MKT')) / (await riskOf('LMT'))).toBeCloseTo(3);
  });

  it('refuses a new order before IBKR lists the positions, without recording it', async () => {
    const broker = new ScriptedBroker();
    broker.account = () => ({ ...ScriptedBroker.prototype.account.call(broker), positionsKnown: false });
    const store = createDecisionStore(openDatabase(':memory:'));
    const order = OrderRequest.parse(airbusOrder());

    expect(await placeOrder(deps(broker, store), order)).toEqual({ kind: 'positions_unknown' });
    expect(store.find(order.clientOrderId)).toBeUndefined();
    expect(broker.calls).toEqual([]);
  });

  it('refuses a new order while the broker is disconnected, without recording it', async () => {
    const broker = new ScriptedBroker();
    broker.offline = true;
    const store = createDecisionStore(openDatabase(':memory:'));
    const order = OrderRequest.parse(airbusOrder());

    expect(await placeOrder(deps(broker, store), order)).toEqual({ kind: 'offline' });
    expect(store.find(order.clientOrderId)).toBeUndefined();
    expect(broker.calls).toEqual([]);
  });

  it('holds a resend while IBKR is disconnected, and sends it once connected again', async () => {
    const broker = new ScriptedBroker({ failures: 1 });
    const store = createDecisionStore(openDatabase(':memory:'));
    const order = OrderRequest.parse(airbusOrder());

    expect(await placeOrder(deps(broker, store), order)).toMatchObject({ kind: 'broker_error' });
    broker.offline = true;
    expect(await placeOrder(deps(broker, store), order)).toEqual({ kind: 'offline' });
    broker.offline = false;
    expect(await placeOrder(deps(broker, store), order)).toMatchObject({ kind: 'placed' });
    expect(broker.calls).toEqual([order.clientOrderId, order.clientOrderId]);
  });

  it('tells a refusal for good from a lost answer: the order is known not to be at the broker', async () => {
    const store = createDecisionStore(openDatabase(':memory:'));
    const refusing = new (class extends ScriptedBroker {
      override async placeBracket(): Promise<never> {
        throw new OrderRefused('refused by the broker (201 not enough margin)');
      }
    })();
    expect(await placeOrder(deps(refusing, store), OrderRequest.parse(airbusOrder()))).toMatchObject({ kind: 'refused', reason: /201 not enough margin/ });
  });

  it('measures an entry waiting on a stock the desk does not follow by its own currency, and lets orders go', async () => {
    const store = createDecisionStore(openDatabase(':memory:'));
    // A bracket placed from TWS on a stock off the lists: its contract says its currency.
    const elsewhere = new (class extends ScriptedBroker {
      override account() {
        const account = super.account();
        const leg = (role: 'entry' | 'stop', price: number) => ({ id: `X-${role}`, symbol: 'KO', action: role === 'entry' ? ('BUY' as const) : ('SELL' as const), role, price, currency: 'USD' as const, qty: 10, ownedByDesk: false, bracket: 'X' });
        return { ...account, orders: [...account.orders, leg('entry', 60), leg('stop', 58)] };
      }
    })();
    expect(await placeOrder(deps(elsewhere, store), OrderRequest.parse(airbusOrder()))).toMatchObject({ kind: 'placed' });
  });

  it('refuses an order prepared on the other account, a resend after a switch included', async () => {
    const broker = new ScriptedBroker();
    const store = createDecisionStore(openDatabase(':memory:'));
    expect(await placeOrder(deps(broker, store), OrderRequest.parse(airbusOrder({ mode: 'live' })))).toEqual({ kind: 'wrong_account', ordered: 'live' });
    expect(broker.calls).toEqual([]);
  });

  // Each account on its own journal, as the engine opens them: nothing there says the order already left elsewhere.
  it('keeps a bracket on the account it was prepared on, the Simulation apart from the demo and live ones', async () => {
    const simulation = new SimulationDouble();
    const demo = new ScriptedBroker();
    const on = (broker: BrokerGateway) => deps(broker, createDecisionStore(openDatabase(':memory:')));
    const [ofSimulation, ofDemo] = [OrderRequest.parse(airbusOrder({ mode: 'sim' })), OrderRequest.parse(airbusOrder({ mode: 'paper' }))];
    expect(await placeOrder(on(demo), ofSimulation)).toEqual({ kind: 'wrong_account', ordered: 'sim' });
    expect(await placeOrder(on(simulation), ofDemo)).toEqual({ kind: 'wrong_account', ordered: 'paper' });
    const live = new ScriptedBroker();
    const account = live.account();
    live.account = () => ({ ...account, mode: 'live' });
    expect(await placeOrder(on(live), ofSimulation)).toEqual({ kind: 'wrong_account', ordered: 'sim' });
    expect([simulation.calls, demo.calls, live.calls]).toEqual([[], [], []]);
    expect(await placeOrder(on(simulation), ofSimulation)).toMatchObject({ kind: 'placed' });
    expect(await placeOrder(on(demo), ofDemo)).toMatchObject({ kind: 'placed' });
  });

  it('takes a resend whose order already filled for placed, any day, and refuses one from another day', async () => {
    const broker = new ScriptedBroker({ failures: 2 });
    const store = createDecisionStore(openDatabase(':memory:'));
    const filledOrder = OrderRequest.parse(airbusOrder());
    const lostOrder = OrderRequest.parse(airbusOrder({ entry: 151 }));
    expect(await placeOrder(deps(broker, store), filledOrder)).toMatchObject({ kind: 'broker_error' });
    expect(await placeOrder(deps(broker, store), lostOrder)).toMatchObject({ kind: 'broker_error' });

    // The next day: the first one filled meanwhile, the second left no trace.
    const nextDay = { ...deps(broker, store), now: () => Date.UTC(2026, 10, 3, 15, 0) };
    const filledBy = (ref: string) => (ref === filledOrder.clientOrderId ? '9001' : undefined);
    expect(await placeOrder({ ...nextDay, filledBy }, filledOrder)).toMatchObject({ kind: 'placed', brokerOrderId: '9001', replayed: true });
    expect(store.placedBrokerOrderId(filledOrder.clientOrderId)).toBe('9001');
    expect(await placeOrder({ ...nextDay, filledBy }, lostOrder)).toEqual({ kind: 'stale' });
    expect(broker.calls).toEqual([filledOrder.clientOrderId, lostOrder.clientOrderId]);
  });

  it('measures a resend again against the market and the cap: the price may have run since the first attempt', async () => {
    const broker = new ScriptedBroker({ failures: 1 });
    const store = createDecisionStore(openDatabase(':memory:'));
    const order = OrderRequest.parse(airbusOrder({ orderType: 'STP', entry: 152 }));
    expect(await placeOrder({ ...deps(broker, store), lastPrice: () => 150 }, order)).toMatchObject({ kind: 'broker_error' });
    // Above the stop entry now: it would fill at once, far from the plan.
    expect(await placeOrder({ ...deps(broker, store), lastPrice: () => 155 }, order)).toMatchObject({ kind: 'market' });
    expect(await placeOrder({ ...deps(broker, store), lastPrice: () => 150, maxOrderValue: 1000 }, order)).toMatchObject({ kind: 'cap' });
    expect(broker.calls).toEqual([order.clientOrderId]);
    expect(await placeOrder({ ...deps(broker, store), lastPrice: () => 150 }, order)).toMatchObject({ kind: 'placed' });
  });

  it('reports an order the broker accepted as placed even when the journal write fails', async () => {
    const gateway = brokerFailing([]);
    const store = createDecisionStore(openDatabase(':memory:'));
    const brokenJournal: DecisionStore = {
      ...store,
      recordPlaced: () => {
        throw new Error('disk full');
      },
    };

    expect(await placeOrder(deps(gateway, brokenJournal), OrderRequest.parse(airbusOrder()))).toMatchObject({
      kind: 'placed',
      brokerOrderId: 'SIM-1-AIR',
      journalWarning: 'Order placed, but not written to the journal: disk full',
    });
  });

  it('surfaces a journal failure that follows a broker failure', async () => {
    const gateway = brokerFailing(['before']);
    const store = createDecisionStore(openDatabase(':memory:'));
    const brokenJournal: DecisionStore = {
      ...store,
      recordFailed: () => {
        throw new Error('disk full');
      },
    };

    expect(await placeOrder(deps(gateway, brokenJournal), OrderRequest.parse(airbusOrder()))).toMatchObject({
      kind: 'broker_error',
      journalError: 'disk full',
    });
  });
});
