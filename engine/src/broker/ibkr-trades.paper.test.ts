import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { ConnectionState, IBApiNext, OrderAction, OrderType, SecType, TimeInForce } from '@stoqey/ib';
import { filter, firstValueFrom, take, timeout } from 'rxjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { API } from '../../../shared/api.ts';
import { roundToTick, tickRule } from '../../../shared/risk.ts';
import { OrderRequest as OrderRequestSchema, type Instrument, type OrderPlaced, type OrderRequest, type OrderType as DeskOrderType, type Side, type TradeSummary, type WatchItem } from '../../../shared/schemas.ts';
import { openDatabase, type Db } from '../db/database.ts';
import { createDesk } from '../desk.ts';
import { buildServer } from '../server.ts';
import { shownOn } from '../test-fixtures.ts';
import { createExecutionStore } from '../trades/execution-store.ts';
import { markTestTrades } from '../trades/current-trades.ts';
import { canonicalOrder, createDecisionStore } from '../trading/decision-store.ts';
import { IbkrGateway } from './ibkr-gateway.ts';
import { isDead } from './ibkr-mapping.ts';

// Real fills on the IBKR paper account, its market open: `npm run test:paper-trades`, with IB Gateway (paper) on
// IBKR_HOST:IBKR_PORT. One share a trade, sent through the engine: it opens, its guards are tried on the open position,
// then it closes at its target or its stop, moved next to the price so that it fills within minutes. At the end every
// order of the suite is cancelled and every share it left is sold or bought back at the market.
const RUN = process.env.IBKR_PAPER_TRADES === '1';
// Where it trades: Wall Street by default, or Xetra while New York is shut (PAPER_TRADES_MARKET=xetra), with iShares'
// bitcoin ETP to buy and large caps for the short, which an ETP may not lend itself to. Each session Monday to Friday
// in its own zone, its opening and closing auctions left out (holidays aside): outside it nothing fills, and the suite
// is skipped.
const MARKETS = {
  us: {
    name: 'US (9:35 am to 3:50 pm in New York)',
    zone: 'America/New_York',
    session: { from: 9 * 60 + 35, to: 15 * 60 + 50 },
    long: { symbol: 'MSFT', currency: 'USD', primaryExchange: 'NASDAQ' },
    short: { symbol: 'NVDA', currency: 'USD', primaryExchange: 'NASDAQ' },
    restarted: { symbol: 'AAPL', currency: 'USD', primaryExchange: 'NASDAQ' },
  },
  paris: {
    name: 'Euronext Paris (9:05 am to 5:20 pm in Paris)',
    zone: 'Europe/Paris',
    session: { from: 9 * 60 + 5, to: 17 * 60 + 20 },
    long: { symbol: 'TTE', currency: 'EUR', primaryExchange: 'SBF' },
    short: { symbol: 'AIR', currency: 'EUR', primaryExchange: 'SBF' },
    restarted: { symbol: 'SAN', currency: 'EUR', primaryExchange: 'SBF' },
  },
  xetra: {
    name: 'Xetra (9:05 am to 5:20 pm in Frankfurt)',
    zone: 'Europe/Berlin',
    session: { from: 9 * 60 + 5, to: 17 * 60 + 20 },
    long: { symbol: 'IB1T', currency: 'EUR', primaryExchange: 'IBIS2' },
    short: { symbol: 'SAP', currency: 'EUR', primaryExchange: 'IBIS' },
    restarted: { symbol: 'DTE', currency: 'EUR', primaryExchange: 'IBIS' },
  },
} satisfies Record<string, { name: string; zone: string; session: { from: number; to: number } } & Record<'long' | 'short' | 'restarted', WatchItem>>;
const chosen = process.env.PAPER_TRADES_MARKET ?? 'us';
const MARKET = MARKETS[chosen in MARKETS ? (chosen as keyof typeof MARKETS) : 'us'];
function sessionOpen(at: Date): boolean {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: MARKET.zone, weekday: 'short', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' }).formatToParts(at);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  const minutes = Number(part('hour')) * 60 + Number(part('minute'));
  return !['Sat', 'Sun'].includes(part('weekday')) && minutes >= MARKET.session.from && minutes < MARKET.session.to;
}
const OPEN = sessionOpen(new Date());
if (RUN && !OPEN) console.warn(`${MARKET.name} session closed: the live trades suite is skipped.`);
const GATEWAY = { host: process.env.IBKR_HOST ?? '127.0.0.1', port: Number(process.env.IBKR_PORT ?? 4002) };
// Client ids of their own, apart from the engine's and the other paper suite's.
const SUITE_CLIENT = 51;
const INSPECTOR_CLIENT = 52;
const CLEANER_CLIENT = 53;
const { long: LONG, short: SHORT, restarted: RESTARTED } = MARKET;
const STOCKS = [LONG, SHORT, RESTARTED];
// Stop and target this far from the price at entry: nothing reaches them unless the test moves them.
const AWAY = 0.03;
// A pending entry nobody will reach.
const CONNECT_MS = 30_000;
const FILL_MS = 240_000;
const TEST_MS = 600_000;
const NUDGE_MS = 5_000;
const POLL_MS = 500;
const CLIENT_RELEASE_MS = 1_000;
// The desk's paper journal. The engine following the account would read the suite's fills as trades placed outside it,
// without a decision: the suite writes each decision there as it sends the order, so that the trade is the desk's own,
// with its stop and target, judged by Hermes as any other; and names it a test as soon as it fills, for the desk and
// Hermes to show it as one.
const DESK_JOURNAL = process.env.DESK_DB_PATH ?? fileURLToPath(new URL('../../../data/desk-demo.db', import.meta.url));

async function connectRaw(clientId: number): Promise<IBApiNext> {
  const ib = new IBApiNext(GATEWAY);
  ib.connect(clientId);
  await firstValueFrom(ib.connectionState.pipe(filter((state) => state === ConnectionState.Connected), timeout(CONNECT_MS)));
  return ib;
}

async function eventually<T>(read: () => Promise<T> | T, done: (value: T) => boolean, ms: number): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (done(value) || Date.now() > deadline) return value;
    await sleep(POLL_MS);
  }
}

describe.skipIf(!RUN || !OPEN)('trades filled on the paper account', { timeout: TEST_MS }, () => {
  let gateway: IbkrGateway;
  let inspector: IBApiNext;
  let db: Db;
  let app: ReturnType<typeof buildServer>;
  let journal: Db | null = null;
  const instruments = new Map<string, Instrument>();
  // What the account held before the suite, which it brings back at the end.
  const baseline = new Map<string, number>();
  const refs = new Set<string>();

  const held = (symbol: string) => gateway.account().positions.find((p) => p.symbol === symbol)?.qty ?? 0;
  const tickOf = (symbol: string, price: number) => tickRule(instruments.get(symbol)!)(price);
  const onTick = (symbol: string, price: number) => roundToTick(price, tickOf(symbol, price));
  // The price the stops and targets are moved next to: the last trade quoted, or the latest one-minute close before
  // any quote came (a close up to a minute old sits ticks away from the market on a drifting stock).
  const lastQuoted = new Map<string, number>();
  const price = async (symbol: string) => lastQuoted.get(symbol) ?? (await gateway.bars(symbol, '1m')).at(-1)!.close;
  // What IBKR holds for an order sent from the engine, as any client sees it. A cancelled order lingers among the open
  // ones for a while: left out.
  const legs = async (ref: string) =>
    (await inspector.getAllOpenOrders())
      .filter((open) => open.order.orderRef === ref && !isDead(open))
      .map((open) => ({
        type: String(open.order.orderType),
        action: String(open.order.action),
        price: open.order.orderType === 'STP' ? open.order.auxPrice : open.order.lmtPrice,
      }));
  const deskLeg = (symbol: string, role: 'stop' | 'target') => gateway.account().orders.find((o) => o.symbol === symbol && o.ownedByDesk && o.role === role);
  const deskView = (symbol: string) => gateway.account().orders.filter((o) => o.symbol === symbol).map((o) => `${o.ownedByDesk ? 'desk' : 'other'} ${o.role} ${o.action} ${o.qty} @${o.price} id=${o.id} bracket=${o.bracket}`);
  const patch = (id: string, price: number) => app.inject({ method: 'PATCH', url: `${API.orders}/${id}`, headers: shownOn('paper'), payload: { price } });
  const fills = async (ref: string) => (await gateway.executions()).filter((e) => e.orderRef === ref);
  const trades = async () => {
    createExecutionStore(db).record(await gateway.executions());
    return (await app.inject(API.trades)).json<TradeSummary[]>();
  };

  // Through the engine, as the ticket sends it; a breach of the account's own state is acknowledged, as the trader would.
  async function send(symbol: string, plan: { side: Side; orderType: DeskOrderType; entry: number; stop: number; target: number }) {
    const order: OrderRequest = {
      ...plan,
      symbol,
      qty: 1,
      mode: 'paper',
      clientOrderId: randomUUID(),
      decision: { thesis: 'A real test of the desk on the paper account', invalidation: 'None, test order' },
    };
    refs.add(order.clientOrderId);
    const post = (payload: OrderRequest) => app.inject({ method: 'POST', url: API.orders, payload });
    const payload = order;
    const sent = await post(payload);
    expect(sent.statusCode, sent.body).toBe(200);
    const placed = sent.json<OrderPlaced>();
    if (journal) {
      const desk = createDecisionStore(journal);
      desk.insert({ clientOrderId: order.clientOrderId, request: canonicalOrder(OrderRequestSchema.parse(payload)), checks: placed.checks, mode: 'paper', submittedAt: Date.now() });
      desk.recordPlaced(order.clientOrderId, placed.brokerOrderId, Date.now());
    }
    return { ref: order.clientOrderId, placed };
  }

  // The trade named a test in the desk's journal as soon as its entry fills, by its first fill as the desk names it.
  async function markFilled(ref: string) {
    const [first] = await eventually(() => fills(ref), (found) => found.length > 0, FILL_MS);
    if (journal && first) markTestTrades(journal, [first.execId]);
  }

  // Moves a leg next to the price until it fills: a target a tick past it, a stop a tick short of it.
  // The leg walked to the price, a tick at a time, until the holding is back to `until` (what the account held before).
  async function closeBy(symbol: string, role: 'stop' | 'target', side: Side, until = baseline.get(symbol)!) {
    const opened = until;
    for (const deadline = Date.now() + FILL_MS; held(symbol) !== opened && Date.now() < deadline; ) {
      const leg = deskLeg(symbol, role);
      const last = await price(symbol);
      const step = tickOf(symbol, last);
      const sign = (side === 'LONG') === (role === 'target') ? 1 : -1;
      if (leg) {
        const moved = await patch(leg.id, onTick(symbol, last + sign * step));
        if (moved.statusCode !== 204) console.log(`[closeBy] ${role} ${leg.id} not moved to ${onTick(symbol, last + sign * step)}: ${moved.statusCode} ${moved.body.slice(0, 200)}`);
      } else console.log(`[closeBy] no ${role} leg of the desk on ${symbol}:`, deskView(symbol));
      await eventually(() => held(symbol), (qty) => qty === opened, NUDGE_MS);
    }
    expect(held(symbol)).toBe(opened);
  }

  // The trade read back once IBKR reported both fills with their commissions, against the fills themselves.
  async function closedTrade(symbol: string, ref: string, side: Side, plannedStop: number) {
    const [entry, exit] = await eventually(
      () => fills(ref),
      (found) => found.length === 2 && found.every((f) => f.commission !== null),
      FILL_MS,
    );
    expect(entry && exit, 'two fills expected').toBeTruthy();
    const trade = (
      await eventually(
        async () => (await trades()).find((t) => t.symbol === symbol && t.closedAt !== null && t.pnl !== null),
        (found) => found !== undefined,
        FILL_MS,
      )
    )!;
    const sign = side === 'LONG' ? 1 : -1;
    const pnl = sign * (exit!.price * exit!.fxToBase - entry!.price * entry!.fxToBase) - entry!.commission! - exit!.commission!;
    expect(trade).toMatchObject({ side, qty: 1, entryPrice: entry!.price, exitPrice: exit!.price, decision: { stop: plannedStop } });
    expect(trade.pnl!).toBeCloseTo(pnl, 6);
    expect(trade.r!).toBeCloseTo(pnl / (Math.abs(entry!.price - plannedStop) * entry!.fxToBase), 6);
    return trade;
  }

  const serve = () => buildServer({ ...createDesk(db, gateway, Date.now), allowedHosts: new Set(['localhost']), logger: false });

  beforeAll(async () => {
    gateway = await IbkrGateway.connect({ ...GATEWAY, clientId: SUITE_CLIENT, watchlist: STOCKS });
    // Never run this suite against real money.
    if (gateway.account().mode !== 'paper') {
      gateway.close();
      throw new Error('Live account detected: this suite places orders on a paper account only.');
    }
    inspector = await connectRaw(INSPECTOR_CLIENT);
    for (const instrument of gateway.instruments()) instruments.set(instrument.symbol, instrument);
    await eventually(() => gateway.account().positionsKnown, Boolean, CONNECT_MS);
    for (const { symbol } of STOCKS) baseline.set(symbol, held(symbol));
    db = openDatabase(':memory:');
    if (existsSync(DESK_JOURNAL)) journal = openDatabase(DESK_JOURNAL);
    app = serve();
    // The engine quotes the stocks the pages watch, none here: the suite asks for its own. A market order then needs a
    // last price the engine received within the minute, and a stock that ticks every few seconds (TTE) may not have
    // sent one by the time the first test posts: the first quote of the stock traded is waited for.
    gateway.quoteOnly(new Set(STOCKS.map((stock) => stock.symbol)));
    gateway.onQuote((quote) => lastQuoted.set(quote.symbol, quote.last));
    await eventually(() => lastQuoted.has(LONG.symbol), Boolean, CONNECT_MS);
  }, CONNECT_MS * 3);

  afterAll(async () => {
    // Each trade is named by its first fill, as the engine names it.
    const firstFills = new Map<string, { execId: string; executedAt: number }>();
    for (const fill of gateway ? await gateway.executions().catch(() => []) : []) {
      if (!fill.orderRef || !refs.has(fill.orderRef)) continue;
      const first = firstFills.get(fill.orderRef);
      if (!first || fill.executedAt < first.executedAt) firstFills.set(fill.orderRef, fill);
    }
    if (journal) {
      markTestTrades(journal, [...firstFills.values()].map((fill) => fill.execId));
      journal.close();
    }
    await app?.close();
    gateway?.close();
    await sleep(CLIENT_RELEASE_MS);
    // The suite's orders go first, from the client that placed them; then whatever it left in shares, at the market.
    const own = await connectRaw(SUITE_CLIENT);
    for (const open of await own.getAllOpenOrders()) if (open.order.clientId === SUITE_CLIENT) own.cancelOrder(open.orderId);
    await sleep(CLIENT_RELEASE_MS * 3);
    own.disconnect();
    const cleaner = await connectRaw(CLEANER_CLIENT);
    const positions = await firstValueFrom(cleaner.getPositions().pipe(take(1), timeout(CONNECT_MS)));
    const now = [...positions.all.values()].flat();
    for (const { symbol, currency } of STOCKS) {
      const position = now.find((p) => p.contract.symbol === symbol && p.contract.secType === SecType.STK);
      const left = (position?.pos ?? 0) - (baseline.get(symbol) ?? 0);
      if (left === 0 || !position) continue;
      await cleaner.placeNewOrder(
        { conId: position.contract.conId, symbol, secType: SecType.STK, exchange: 'SMART', currency },
        { action: left > 0 ? OrderAction.SELL : OrderAction.BUY, totalQuantity: Math.abs(left), orderType: OrderType.MKT, tif: TimeInForce.DAY, transmit: true, orderRef: 'paper-trades-cleanup' },
      );
    }
    const mine = async () => (await inspector.getAllOpenOrders()).filter((open) => refs.has(open.order.orderRef ?? ''));
    const ordersLeft = await eventually(mine, (orders) => orders.length === 0, CONNECT_MS);
    cleaner.disconnect();
    inspector.disconnect();
    expect(ordersLeft).toEqual([]);
  }, CONNECT_MS * 4);

  it('opens a long at the market, keeps its stop, takes a tighter one and closes at its target', async () => {
    const { symbol } = LONG;
    const last = await price(symbol);
    const plan = { side: 'LONG' as const, orderType: 'MKT' as const, entry: onTick(symbol, last), stop: onTick(symbol, last * (1 - AWAY)), target: onTick(symbol, last * (1 + AWAY)) };
    const { ref } = await send(symbol, plan);

    expect(await eventually(() => held(symbol), (qty) => qty === baseline.get(symbol)! + 1, FILL_MS)).toBe(baseline.get(symbol)! + 1);
    await markFilled(ref);
    // The entry filled: its stop and target work at IBKR, and the open risk counts the share down to the stop.
    const working = await eventually(() => legs(ref), (found) => found.length === 2, FILL_MS);
    expect(working).toEqual(
      expect.arrayContaining([
        { type: 'STP', action: 'SELL', price: plan.stop },
        { type: 'LMT', action: 'SELL', price: plan.target },
      ]),
    );
    expect(Number.isFinite(gateway.account().openRiskPct)).toBe(true);
    expect(gateway.account().openRiskPct).toBeGreaterThan(0);

    // The stop guarding the share cannot go, nor move away past the trade limit (twice the capital's 1 %).
    const stop = deskLeg(symbol, 'stop')!;
    const cancelled = await app.inject({ method: 'DELETE', url: `${API.orders}/${stop.id}`, headers: shownOn('paper') });
    expect(cancelled.statusCode).toBe(409);
    const { nav, fxToBase } = gateway.account();
    const tooFar = onTick(symbol, plan.entry - (nav * 0.02) / fxToBase.USD!);
    if (tooFar > 0) expect((await patch(stop.id, tooFar)).statusCode).toBe(409);
    const tighter = onTick(symbol, last * (1 - AWAY / 2));
    expect((await patch(stop.id, tighter)).statusCode).toBe(204);
    expect(await eventually(() => legs(ref), (found) => found.some((l) => l.type === 'STP' && l.price === tighter), FILL_MS)).toEqual(
      expect.arrayContaining([{ type: 'STP', action: 'SELL', price: tighter }]),
    );

    await closeBy(symbol, 'target', 'LONG');
    // The target filled and IBKR cancelled the stop with it.
    expect(await eventually(() => legs(ref), (found) => found.length === 0, FILL_MS)).toEqual([]);
    await closedTrade(symbol, ref, 'LONG', plan.stop);
  });

  it('opens a short on a marketable limit and closes at its stop, at the market', async () => {
    const { symbol } = SHORT;
    const last = await price(symbol);
    // A sell limit under the price fills at once, at the market or better.
    const plan = { side: 'SHORT' as const, orderType: 'LMT' as const, entry: onTick(symbol, last * 0.998), stop: onTick(symbol, last * (1 + AWAY)), target: onTick(symbol, last * (1 - AWAY)) };
    const { ref } = await send(symbol, plan);

    expect(await eventually(() => held(symbol), (qty) => qty === baseline.get(symbol)! - 1, FILL_MS)).toBe(baseline.get(symbol)! - 1);
    await markFilled(ref);
    const working = await eventually(() => legs(ref), (found) => found.length === 2, FILL_MS);
    expect(working).toEqual(
      expect.arrayContaining([
        { type: 'STP', action: 'BUY', price: plan.stop },
        { type: 'LMT', action: 'BUY', price: plan.target },
      ]),
    );

    await closeBy(symbol, 'stop', 'SHORT');
    expect(await eventually(() => legs(ref), (found) => found.length === 0, FILL_MS)).toEqual([]);
    const trade = await closedTrade(symbol, ref, 'SHORT', plan.stop);
    // Stopped a tick or so above the entry: a small loss, far from one R.
    expect(trade.r!).toBeGreaterThan(-1);
  });

  it('adds a target to a lone stop as one OCA pair, then closes the position through the desk: the pair cancelled, the share sold', async () => {
    const { symbol } = LONG;
    const last = await price(symbol);
    const plan = { side: 'LONG' as const, orderType: 'MKT' as const, entry: onTick(symbol, last), stop: onTick(symbol, last * (1 - AWAY)), target: onTick(symbol, last * (1 + AWAY)) };
    const { ref } = await send(symbol, plan);
    expect(await eventually(() => held(symbol), (qty) => qty === baseline.get(symbol)! + 1, FILL_MS)).toBe(baseline.get(symbol)! + 1);
    await markFilled(ref);
    await eventually(() => legs(ref), (found) => found.length === 2, FILL_MS);
    // The target cancelled: IBKR takes the bracket's stop with it, their OCA group going together. A stop alone is
    // then put back through the ticket.
    const target = deskLeg(symbol, 'target')!;
    expect((await app.inject({ method: 'DELETE', url: `${API.orders}/${target.id}`, headers: shownOn('paper') })).statusCode).toBe(204);
    expect(await eventually(() => legs(ref), (found) => found.length === 0, FILL_MS)).toEqual([]);
    const stopRef = randomUUID();
    refs.add(stopRef);
    const stopped = await app.inject({ method: 'POST', url: API.orders, payload: { kind: 'simple', clientOrderId: stopRef, mode: 'paper', symbol, action: 'SELL', orderType: 'STP', price: plan.stop, qty: 1 } });
    expect(stopped.statusCode, stopped.body).toBe(200);
    expect(await eventually(() => legs(stopRef), (found) => found.length === 1, FILL_MS)).toEqual([{ type: 'STP', action: 'SELL', price: plan.stop }]);
    await eventually(() => deskLeg(symbol, 'stop')?.id, (id) => id !== undefined, FILL_MS);
    console.log('[pair] engine view before the target:', deskView(symbol), 'held', held(symbol));
    // A target added through the ticket: paired with the stop in one OCA group under the new order's reference, the
    // lone stop gone. IBKR counts the pair once: no short sale in its eyes.
    const pairRef = randomUUID();
    refs.add(pairRef);
    const sent = await app.inject({ method: 'POST', url: API.orders, payload: { kind: 'simple', clientOrderId: pairRef, mode: 'paper', symbol, action: 'SELL', orderType: 'LMT', price: plan.target, qty: 1 } });
    console.log('[pair] answer:', sent.statusCode, sent.body.slice(0, 300));
    expect(sent.statusCode, sent.body).toBe(200);
    expect(await eventually(() => legs(stopRef), (found) => found.length === 0, FILL_MS)).toEqual([]);
    const pair = await eventually(() => legs(pairRef), (found) => found.length === 2, FILL_MS);
    expect(pair).toEqual(expect.arrayContaining([{ type: 'STP', action: 'SELL', price: plan.stop }, { type: 'LMT', action: 'SELL', price: plan.target }]));
    const raw = (await inspector.getAllOpenOrders()).filter((open) => open.order.orderRef === pairRef);
    expect(new Set(raw.map((open) => open.order.ocaGroup))).toEqual(new Set([`oca-${pairRef}`]));
    // The close through the desk: the target then the stop cancelled, the share sold at the market, nothing left; the
    // close is confirmed by its own fill, under its own reference.
    const closed = await app.inject({ method: 'POST', url: `${API.positions}/${symbol}/close`, headers: shownOn('paper') });
    expect(closed.statusCode, closed.body).toBe(204);
    expect(await eventually(() => held(symbol), (qty) => qty === baseline.get(symbol)!, FILL_MS)).toBe(baseline.get(symbol)!);
    expect(await eventually(() => legs(pairRef), (found) => found.length === 0, FILL_MS)).toEqual([]);
    expect((await gateway.executions()).some((e) => e.orderRef === `close-${symbol}`)).toBe(true);
  });

  it('pairs a target on a third of the position with a stop of its size, the stop on the rest alone: the target filled, the rest keeps its stop', async () => {
    const { symbol } = LONG;
    const last = await price(symbol);
    const before = held(symbol);
    const simple = (clientOrderId: string, order: Record<string, unknown>) =>
      app.inject({ method: 'POST', url: API.orders, payload: { kind: 'simple', clientOrderId, mode: 'paper', symbol, ...order } });
    // Orders a test before may have left on the stock: cancelled, so that the stop placed here is the only exit.
    for (const left of gateway.account().orders.filter((o) => o.symbol === symbol && o.ownedByDesk)) await app.inject({ method: 'DELETE', url: `${API.orders}/${left.id}`, headers: shownOn('paper') });
    await eventually(() => gateway.account().orders.filter((o) => o.symbol === symbol && o.ownedByDesk).length, (n) => n === 0, FILL_MS);
    // Three shares at the market through the ticket, then a stop alone on the three.
    const entryRef = randomUUID();
    refs.add(entryRef);
    const bought = await simple(entryRef, { action: 'BUY', orderType: 'MKT', price: null, qty: 3 });
    expect(bought.statusCode, bought.body).toBe(200);
    expect(await eventually(() => held(symbol), (qty) => qty === before + 3, FILL_MS)).toBe(before + 3);
    const stopRef = randomUUID();
    refs.add(stopRef);
    const stopped = await simple(stopRef, { action: 'SELL', orderType: 'STP', price: onTick(symbol, last * (1 - AWAY)), qty: 3 });
    expect(stopped.statusCode, stopped.body).toBe(200);
    await eventually(() => legs(stopRef), (found) => found.length === 1, FILL_MS);
    await eventually(() => deskLeg(symbol, 'stop')?.id, (id) => id !== undefined, FILL_MS);
    console.log('[pair 3/1] engine view before the target:', deskView(symbol), 'held', held(symbol));
    // A target on one share: paired with a stop of one share in one OCA group, the stop on the two others alone at the
    // same price, the lone stop of three gone.
    const pairRef = randomUUID();
    refs.add(pairRef);
    const sent = await simple(pairRef, { action: 'SELL', orderType: 'LMT', price: onTick(symbol, last * (1 + AWAY)), qty: 1 });
    console.log('[pair 3/1] answer:', sent.statusCode, sent.body.slice(0, 300));
    expect(sent.statusCode, sent.body).toBe(200);
    expect(await eventually(() => legs(stopRef), (found) => found.length === 0, FILL_MS)).toEqual([]);
    const rawOf = (ref: string) => async () =>
      (await inspector.getAllOpenOrders())
        .filter((open) => open.order.orderRef === ref && !isDead(open))
        .map((open) => ({ type: String(open.order.orderType), qty: Number(open.order.totalQuantity), oca: open.order.ocaGroup || null }));
    const pair = rawOf(pairRef);
    const rest = rawOf(`${pairRef}:rest`);
    expect(await eventually(pair, (found) => found.length === 2, FILL_MS)).toEqual(expect.arrayContaining([{ type: 'STP', qty: 1, oca: `oca-${pairRef}` }, { type: 'LMT', qty: 1, oca: `oca-${pairRef}` }]));
    expect(await eventually(rest, (found) => found.length === 1, FILL_MS)).toEqual([{ type: 'STP', qty: 2, oca: null }]);
    // The target walked to the price until it fills: one share sold, its stop gone with it at IBKR, the stop on the two
    // others untouched.
    await closeBy(symbol, 'target', 'LONG', before + 2);
    expect(await eventually(pair, (found) => found.length === 0, FILL_MS)).toEqual([]);
    expect(await rest()).toEqual([{ type: 'STP', qty: 2, oca: null }]);
    // The rest closed through the desk: the stop cancelled, two shares sold at the market.
    const closed = await app.inject({ method: 'POST', url: `${API.positions}/${symbol}/close`, headers: shownOn('paper') });
    expect(closed.statusCode, closed.body).toBe(204);
    expect(await eventually(() => held(symbol), (qty) => qty === before, FILL_MS)).toBe(before);
    expect(await eventually(rest, (found) => found.length === 0, FILL_MS)).toEqual([]);
  });

  it('keeps a stop moved after a restart of the engine in its bracket: the target fill cancels it', async () => {
    const { symbol } = RESTARTED;
    const last = await price(symbol);
    const plan = { side: 'LONG' as const, orderType: 'MKT' as const, entry: onTick(symbol, last), stop: onTick(symbol, last * (1 - AWAY)), target: onTick(symbol, last * (1 + AWAY)) };
    const { ref } = await send(symbol, plan);
    expect(await eventually(() => held(symbol), (qty) => qty === baseline.get(symbol)! + 1, FILL_MS)).toBe(baseline.get(symbol)! + 1);
    await markFilled(ref);

    // The engine restarted: a new connection, the bracket read back from IBKR with its OCA group alone.
    await app.close();
    gateway.close();
    await sleep(CLIENT_RELEASE_MS);
    gateway = await IbkrGateway.connect({ ...GATEWAY, clientId: SUITE_CLIENT, watchlist: STOCKS });
    app = serve();
    await eventually(() => gateway.account().positionsKnown, Boolean, CONNECT_MS);
    const stop = await eventually(() => deskLeg(symbol, 'stop'), Boolean, CONNECT_MS);
    const tighter = onTick(symbol, stop!.price! + (last - stop!.price!) / 3);
    expect((await patch(stop!.id, tighter)).statusCode).toBe(204);
    const groups = new Set((await inspector.getAllOpenOrders()).filter((open) => open.order.orderRef === ref).map((open) => open.order.ocaGroup));
    expect(groups.size).toBe(1);

    await closeBy(symbol, 'target', 'LONG');
    // The moved stop left with its target's fill: no order of the bracket is left to open a short.
    expect(await eventually(() => legs(ref), (found) => found.length === 0, FILL_MS)).toEqual([]);
    expect(held(symbol)).toBe(baseline.get(symbol));
  });
});
