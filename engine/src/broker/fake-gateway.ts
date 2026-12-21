import { futureRoots } from '../../../shared/index-futures.ts';
import { activeStops, fxRate, roundToTick } from '../../../shared/risk.ts';
import { applyFill, roleOf } from '../../../shared/orders.ts';
import { commissionOf } from '../lab/ledger.ts';
import type { AlpacaMarket } from './alpaca-market.ts';
import { continuousRoot, isIsin, type ScanCode, type ScanMarket, type ScanRow, type Bar, type BrokerAccount, type Instrument, type OpenPosition, type OrderType, type Period, type PlanLevel, type Quote, type SymbolMatch, type WorkingOrder, type ChartSession } from '../../../shared/schemas.ts';
import type { WatchItem } from '../../../shared/schemas.ts';
import { MINUTE_MS } from '../../../shared/time.ts';
import { type ExitPair, OrderRefused, type BracketOrder, type BrokerExecution, type BrokerGateway, type PlacedOrder, type SingleOrder } from './gateway.ts';
import { openRiskPct } from './ibkr-mapping.ts';
import { FIXTURES, MINUTES_PER_SESSION, SIMULATION, UNIVERSE, barTimes, gaussian, history, pageOf, seededRandom, seriesKey, type Fixture } from './demo-bars.ts';
import { t } from '../../../shared/i18n.ts';

const MAX_MATCHES = 12;
// The exchange of each scanned market, as the simulated stocks name it: none of them trades at Xetra nor in Hong Kong.
const SCANNED_EXCHANGE: Record<ScanMarket, string> = { US: 'NASDAQ', PARIS: 'Euronext', XETRA: 'IBIS', HK: 'SEHK' };

// The showcase's seed records the fills that opened them, so that Trades shows them as the broker holds them.
export const POSITIONS: Pick<OpenPosition, 'symbol' | 'qty' | 'avgCost'>[] = [
  { symbol: 'AAPL', qty: 20, avgCost: 182.4 },
  { symbol: 'AIR', qty: 30, avgCost: 149.8 },
  // A short, for the orders that buy one back; on a stock no bracket of the suites trades.
  { symbol: 'SAN', qty: -30, avgCost: 94.2 },
];

// Placed elsewhere (TWS, mobile): shown, never changed by the desk.
// The simulated broker's own orders always have a price: it fills an order at the market at once.
type FakeOrder = WorkingOrder & { price: number };

const ORDERS: FakeOrder[] = [
  { id: 'SIM-AAPL-STOP', symbol: 'AAPL', action: 'SELL', role: 'stop', price: 178, qty: 20, ownedByDesk: false, bracket: null },
  { id: 'SIM-AAPL-TARGET', symbol: 'AAPL', action: 'SELL', role: 'target', price: 196, qty: 20, ownedByDesk: false, bracket: null },
  // Under every low the demo history prints: a desk stop within the candles is always the lowest line.
  { id: 'SIM-AIR-STOP', symbol: 'AIR', action: 'SELL', role: 'stop', price: 140, qty: 30, ownedByDesk: false, bracket: null },
  { id: 'SIM-SAN-STOP', symbol: 'SAN', action: 'BUY', role: 'stop', price: 97, qty: 30, ownedByDesk: false, bracket: null },
  { id: 'SIM-NVDA-ENTRY', symbol: 'NVDA', action: 'BUY', role: 'entry', price: 112, qty: 50, ownedByDesk: false, bracket: null },
];

const toInstrument = ({ symbol, name, currency, exchange, minTick, isin }: Fixture): Instrument => ({
  symbol,
  name,
  currency,
  exchange,
  isin: isin ?? null,
  minTick,
  tickBands: [{ lowEdge: 0, increment: minTick }],
  quotes: 'simulated',
});

// A simulated fill's commission, in the base currency.
const COMMISSION = 2;

const buys = (order: Pick<FakeOrder, 'action'>) => order.action === 'BUY';
// Where a simulated order fills against the last price, by its type: a limit at its price or better once reached, a
// stop or a market order at the last price; null while the price has not reached it. A stop limit is a limit once its
// stop is reached (#triggered); one without a limit fills as a stop.
function fillPrice(order: Pick<FakeOrder, 'price' | 'action'>, type: OrderType, last: number): number | null {
  if (type === 'MKT') return last;
  const buying = buys(order);
  const reached = (type === 'LMT') === buying ? last <= order.price : last >= order.price;
  if (!reached) return null;
  return type === 'STP' || type === 'STPLMT' ? last : buying ? Math.min(order.price, last) : Math.max(order.price, last);
}
const fixtureOf = (symbol: string) => UNIVERSE.find((f) => f.symbol === symbol);

// fills: the desk's brackets fill as the price reaches them, as at IBKR: a limit entry at its price or better, a stop or
// market entry at the market; then its stop at the market once touched, or its target at its price or better, the
// other one cancelled with it; an order alone by its type. Off, nothing fills (the interface tests' broker).
// simulated: the desk's simulation, not a stand-in for IBKR (the tests', the development's): its account says so.
// market: the real US market (Alpaca) in place of the simulated one: its stocks, bars and last prices, the fills on them;
// the account starts with cash alone, in dollars, and `journal`, its fills kept from before, rebuilt on it.
type Options = { now?: () => number; tickMs?: number; fills?: boolean; simulated?: boolean; market?: RealMarket; journal?: readonly BrokerExecution[]; book?: SimBookStore };
// On real prices, the orders still working and what the fills need of them, kept across restarts and account switches:
// the positions come back from the journal, the orders from here.
export type SimBook = { orders: FakeOrder[]; entryTypes: [string, OrderType][]; refs: [string, string][]; placed: [string, PlacedOrder][] };
export type SimBookStore = { read: () => SimBook | null; write: (book: SimBook) => void };
export type RealMarket = Pick<AlpacaMarket, 'instruments' | 'follow' | 'followAll' | 'unfollow' | 'search' | 'scan' | 'bars' | 'onBar' | 'quote' | 'onQuote' | 'onState' | 'quoteOnly' | 'state' | 'close'>;

// The Simulation on real prices starts with this cash, in dollars: the market it trades is American.
export const REAL_SIM_CASH_USD = 50_000;

export class FakeGateway implements BrokerGateway {
  #now: () => number;
  #next = seededRandom(SIMULATION.seed);
  #series = new Map<string, { fixture: Fixture; period: Period; bars: Bar[] }>();
  #lastPrice = new Map<string, number>();
  #barListeners = new Map<string, Set<(bar: Bar) => void>>();
  #accountListeners = new Set<(account: BrokerAccount) => void>();
  #placed = new Map<string, PlacedOrder>();
  #orders: FakeOrder[] = ORDERS.map((order) => ({ ...order }));
  #ticks = 0;
  // The fixtures, and whatever is held: a position is followed whether it is listed or not, as at IBKR.
  #followed = new Set([...FIXTURES.map((f) => f.symbol), ...POSITIONS.map((p) => p.symbol)]);
  #quoteListeners = new Set<(quote: Quote) => void>();
  #previousClose = new Map<string, number | null>();
  #fills: boolean;
  #positions = new Map(POSITIONS.map((p) => [p.symbol, { qty: p.qty, avgCost: p.avgCost }]));
  #executions: BrokerExecution[] = [];
  // Of the desk's brackets: the entry's order type, the reference every leg carries.
  #entryTypes = new Map<string, OrderType>();
  #refs = new Map<string, string>();
  #market: RealMarket | null = null;
  // On real prices: the cash and the gains taken, as the fills leave them; the ids of this run apart from the last one's.
  #cash = REAL_SIM_CASH_USD;
  #realized = 0;
  #idPrefix = 'SIM';
  #book: SimBookStore | null = null;
  #written = '';
  #account: Omit<BrokerAccount, 'positions' | 'orders'> = {
    mode: 'paper',
    connected: true,
    baseCurrency: 'EUR',
    nav: 48_250,
    grossPositionValue: 21_400,
    dayPnl: -186,
    openRiskPct: 0.9,
    marginCushion: 0.71,
    // Consistent with the capital: the cushion is the excess liquidity over it.
    balances: {
      cash: 26_850,
      buyingPower: 64_500,
      availableFunds: 32_250,
      excessLiquidity: 34_260,
      initMargin: 16_000,
      maintMargin: 13_990,
      unrealizedPnl: 412,
      realizedPnl: 0,
      // No loan: the cash is positive.
      accruedCash: 0,
    },
    cashByCurrency: [{ currency: 'EUR', amount: 26_850, base: 26_850 }],
    fxToBase: { EUR: 1, USD: 0.92, HKD: 0.11 },
  };

  constructor({ now = Date.now, tickMs = 1000, fills = false, simulated = false, market, journal = [], book }: Options = {}) {
    this.#now = now;
    this.#fills = fills;
    if (simulated) this.#account = { ...this.#account, simulated: true };
    if (market) {
      this.#market = market;
      this.#positions.clear();
      const kept = book?.read();
      this.#book = book ?? null;
      this.#orders = kept?.orders ?? [];
      this.#entryTypes = new Map(kept?.entryTypes);
      this.#refs = new Map(kept?.refs);
      this.#placed = new Map(kept?.placed);
      this.#idPrefix = `SIM-${now().toString(36)}`;
      for (const fill of journal) this.#settle(fill.symbol, fill.side === 'BUY' ? fill.qty : -fill.qty, fill.price, fill.fxToBase, fill.commission ?? 0);
      this.#executions = journal.map((fill) => ({ ...fill }));
      market.onQuote((quote) => this.#priced(quote));
      market.onState(() => this.#emitAccount());
      // Held or with an order, listed or not: followed for its price (the NAV, the fills, a close), as at IBKR.
      const traded = [...new Set([...this.#positions.keys(), ...this.#orders.map((o) => o.symbol)])];
      if (traded.length > 0) void market.followAll(traded.map((symbol) => ({ symbol, currency: 'USD', primaryExchange: 'SMART' })));
      return;
    }
    if (tickMs > 0) setInterval(() => this.#tick(tickMs), tickMs).unref();
  }

  close(): void {
    this.#market?.close();
  }

  instruments(): Instrument[] {
    if (this.#market) return this.#market.instruments();
    return UNIVERSE.filter((f) => this.#followed.has(f.symbol)).map(toInstrument);
  }

  async searchSymbols(query: string): Promise<SymbolMatch[]> {
    if (this.#market) return this.#market.search(query, this.#market.instruments().filter((i) => i.quotes === 'alpaca'));
    const wanted = query.trim().toUpperCase();
    const futures = futureRoots(query);
    return UNIVERSE.filter((f) => (isIsin(wanted) ? f.isin === wanted : f.symbol.startsWith(wanted) || f.name.toUpperCase().includes(wanted) || futures.includes(continuousRoot(f.symbol) ?? '')))
      .slice(0, MAX_MATCHES)
      .map(({ symbol, name, currency, exchange }) => ({ symbol, name, currency, exchange }));
  }

  // IBKR's scanner on the simulated market: its stocks of that market, by the day's change or by their volume.
  async scan(code: ScanCode, market: ScanMarket): Promise<ScanRow[]> {
    if (this.#market) return this.#market.scan(code, market);
    const change = (symbol: string) => {
      const quote = this.quote(symbol);
      return quote?.previousClose ? quote.last / quote.previousClose - 1 : 0;
    };
    const order: Record<ScanCode, (f: Fixture) => number> = {
      TOP_PERC_GAIN: (f) => -change(f.symbol),
      TOP_PERC_LOSE: (f) => change(f.symbol),
      MOST_ACTIVE: (f) => -f.minuteVolume * f.price,
      HOT_BY_VOLUME: (f) => -f.minuteVolume,
      HIGH_VS_52W_HL: (f) => -change(f.symbol),
      LOW_VS_52W_HL: (f) => change(f.symbol),
    };
    return UNIVERSE.filter((f) => f.exchange === SCANNED_EXCHANGE[market])
      .sort((a, b) => order[code](a) - order[code](b))
      .map(({ symbol, name, currency, exchange }, i) => ({ rank: i + 1, symbol, name, currency, exchange }));
  }

  async follow(item: WatchItem): Promise<Instrument> {
    if (this.#market) return this.#market.follow(item);
    const fixture = UNIVERSE.find((f) => f.symbol === item.symbol && f.currency === item.currency);
    if (!fixture) throw new Error(`Contrat introuvable ou hors EUR/USD : ${item.symbol}`);
    this.#followed.add(fixture.symbol);
    return toInstrument(fixture);
  }

  unfollow(symbol: string): void {
    if (this.#market) return this.#market.unfollow(symbol);
    this.#followed.delete(symbol);
  }

  // The stocks quoted, in the desk's order: on real prices, the first ones go on Alpaca's stream.
  quoteOnly(symbols: ReadonlySet<string>): void {
    this.#market?.quoteOnly(symbols);
  }

  account(): BrokerAccount {
    const positions = [...this.#positions].map(([symbol, { qty, avgCost }]) => ({
      symbol,
      qty,
      avgCost,
      currency: this.#currencyOf(symbol),
      marketPrice: this.lastPrice(symbol) ?? Number.NaN,
      tracked: true,
    }));
    const orders = this.#orders.map((o) => ({ ...o }));
    if (this.#market) return this.#realAccount(positions, orders, this.#market);
    const { fxToBase, nav } = this.#account;
    return {
      ...this.#account,
      // Filling, the risk to the stops follows the positions as IBKR's does; the demo keeps its set figure.
      openRiskPct: this.#fills ? openRiskPct(positions, activeStops(orders), fxToBase, nav) : this.#account.openRiskPct,
      positions,
      orders,
    };
  }

  // Sets a stock's price at once, as a test's market would; filling, the orders it reaches fill.
  setPrice(symbol: string, price: number): void {
    this.#lastPrice.set(symbol, price);
    this.#trail(symbol);
    if (this.#fills) this.#match(symbol);
    const quote = this.quote(symbol);
    if (quote) for (const listener of this.#quoteListeners) listener(quote);
    this.#emitAccount();
  }

  lastPrice(symbol: string): number | undefined {
    if (this.#market) return this.#lastPrice.get(symbol) ?? this.#market.quote(symbol)?.last;
    return this.#lastPrice.get(symbol) ?? fixtureOf(symbol)?.price;
  }

  // One session only: the simulated prices trade the regular hours.
  async bars(symbol: string, period: Period, to?: number, session?: ChartSession): Promise<Bar[]> {
    if (this.#market) return this.#market.bars(symbol, period, to, session);
    const series = this.#seriesFor(symbol, period);
    return series ? pageOf(series.bars, to) : [];
  }

  // The simulated S&P 500.
  benchmarkBars(): Promise<Bar[]> {
    return this.#market ? this.#market.bars('SPY', '1D') : this.bars('SPX.IND', '1D');
  }

  onBar(symbol: string, period: Period, listener: (bar: Bar) => void, session?: ChartSession): () => void {
    if (this.#market) return this.#market.onBar(symbol, period, listener, session);
    this.#seriesFor(symbol, period);
    const key = seriesKey(symbol, period);
    const listeners = this.#barListeners.get(key) ?? new Set();
    listeners.add(listener);
    this.#barListeners.set(key, listeners);
    return () => listeners.delete(listener);
  }

  onAccount(listener: (account: BrokerAccount) => void): () => void {
    this.#accountListeners.add(listener);
    return () => this.#accountListeners.delete(listener);
  }

  onQuote(listener: (quote: Quote) => void): () => void {
    this.#quoteListeners.add(listener);
    // On real prices, the last ones read so far at once: the stream only tells the trades from now on.
    for (const instrument of this.#market?.instruments() ?? []) {
      const quote = this.quote(instrument.symbol);
      if (quote) listener(quote);
    }
    return () => this.#quoteListeners.delete(listener);
  }

  quote(symbol: string): Quote | undefined {
    if (this.#market) {
      const quote = this.#market.quote(symbol);
      const set = this.#lastPrice.get(symbol);
      return quote && set !== undefined ? { ...quote, last: set } : quote;
    }
    const fixture = fixtureOf(symbol);
    const last = this.lastPrice(symbol);
    if (!fixture || last === undefined) return undefined;
    if (!this.#previousClose.has(symbol)) this.#previousClose.set(symbol, history(fixture, '1D', this.#now()).at(-2)?.close ?? null);
    return { symbol, last, previousClose: this.#previousClose.get(symbol) ?? null, session: 'regular' };
  }

  // An order already placed under this ref is answered as it was: a resend is no second order.
  #placedUnder(ref: string, symbol: string): [PlacedOrder, boolean] {
    const existing = this.#placed.get(ref);
    if (existing) return [existing, false];
    // On real prices, no order on a stock Alpaca does not price: nothing would ever fill it.
    if (this.#market && this.lastPrice(symbol) === undefined) throw new OrderRefused(t('Pas de cours pour {symbol}.', { symbol }));
    const placed = { brokerOrderId: `${this.#idPrefix}-${this.#placed.size + 1}-${symbol}` };
    this.#placed.set(ref, placed);
    return [placed, true];
  }

  async placeBracket(order: BracketOrder): Promise<PlacedOrder> {
    const [placed, fresh] = this.#placedUnder(order.ref, order.symbol);
    if (!fresh) return placed;
    if (order.orderType !== 'MKT' || this.#fills) {
      const [open, close] = order.side === 'LONG' ? (['BUY', 'SELL'] as const) : (['SELL', 'BUY'] as const);
      const leg = (role: PlanLevel, action: WorkingOrder['action']): FakeOrder => ({
        id: `${placed.brokerOrderId}-${role}`,
        symbol: order.symbol,
        action,
        role,
        price: order[role],
        orderType: role === 'entry' ? order.orderType : role === 'stop' ? 'STP' : 'LMT',
        qty: order.qty,
        ownedByDesk: true,
        bracket: placed.brokerOrderId,
        ...(order.outsideRth && (role === 'target' || (role === 'entry' && order.orderType === 'LMT')) ? { outsideRth: true } : {}),
        tif: role === 'entry' ? (order.tif ?? 'DAY') : 'GTC',
        ...(role === 'stop' && order.trail ? { trail: order.trail } : {}),
      });
      this.#orders.push(leg('entry', open), leg('target', close), leg('stop', close));
      this.#entryTypes.set(`${placed.brokerOrderId}-entry`, order.orderType);
      this.#refs.set(placed.brokerOrderId, order.ref);
      if (this.#fills) this.#match(order.symbol);
      this.#emitAccount();
    }
    return placed;
  }

  async placeSingle(order: SingleOrder): Promise<PlacedOrder> {
    const [placed, fresh] = this.#placedUnder(order.ref, order.symbol);
    if (!fresh) return placed;
    const role = roleOf(this.#positions.get(order.symbol)?.qty ?? 0, order.action, order.orderType);
    const last = this.lastPrice(order.symbol);
    // With a stop or a target attached, a bracket of its own: they work once it fills.
    const bracket = order.stop != null || order.target != null ? placed.brokerOrderId : null;
    const id = bracket === null ? placed.brokerOrderId : `${placed.brokerOrderId}-entry`;
    const legs = (['target', 'stop'] as const).flatMap((leg): FakeOrder[] => {
      const price = order[leg];
      if (price == null) return [];
      const exit = order.action === 'BUY' ? 'SELL' : 'BUY';
      return [{ id: `${placed.brokerOrderId}-${leg}`, symbol: order.symbol, action: exit, role: leg, price, orderType: leg === 'stop' ? 'STP' : 'LMT', qty: order.qty, ownedByDesk: true, bracket, tif: 'GTC', ...(order.outsideRth && leg === 'target' ? { outsideRth: true } : {}) }];
    });
    this.#refs.set(placed.brokerOrderId, order.ref);
    // At the market on real prices: it waits for the session, as at a broker, and fills at its first trade.
    if (order.price === null && this.#market && last !== undefined) {
      this.#orders.push({ id, symbol: order.symbol, action: order.action, role, price: last, orderType: 'MKT', qty: order.qty, ownedByDesk: true, bracket, tif: order.tif ?? 'DAY' }, ...legs);
      if (bracket !== null) this.#entryTypes.set(id, 'MKT');
      if (this.#fills) this.#match(order.symbol);
      this.#emitAccount();
      return placed;
    }
    // At the market: filled at once at the last price, as the simulated market has no queue.
    if (order.price === null) {
      if (last === undefined) throw new OrderRefused(t('Pas de cours pour {symbol}.', { symbol: order.symbol }));
      this.#fill({ id, symbol: order.symbol, action: order.action, role, price: last, qty: order.qty, ownedByDesk: true, bracket }, last);
      this.#orders.push(...legs);
      this.#emitAccount();
      return placed;
    }
    this.#orders.push({ id, symbol: order.symbol, action: order.action, role, price: order.price, orderType: order.orderType, qty: order.qty, ownedByDesk: true, bracket, tif: order.tif ?? 'GTC', ...(order.trail ? { trail: order.trail } : {}), ...(order.outsideRth && (order.orderType === 'LMT' || order.orderType === 'STPLMT') ? { outsideRth: true } : {}), ...(order.orderType === 'STPLMT' && order.limitPrice != null ? { limitPrice: order.limitPrice } : {}) }, ...legs);
    if (bracket !== null) this.#entryTypes.set(id, order.orderType);
    if (this.#fills) this.#match(order.symbol);
    this.#emitAccount();
    return placed;
  }

  async placedUnder(ref: string): Promise<PlacedOrder | null> {
    return this.#placed.get(ref) ?? null;
  }

  async placeExitPair(order: ExitPair): Promise<PlacedOrder> {
    const [placed, fresh] = this.#placedUnder(order.ref, order.symbol);
    if (!fresh) return placed;
    this.#refs.set(placed.brokerOrderId, order.ref);
    // One bracket without an entry: the leg filled takes the other with it, as at IBKR.
    const leg = (role: 'stop' | 'target', price: number): FakeOrder => ({ id: `${placed.brokerOrderId}-${role}`, symbol: order.symbol, action: order.action, role, price, orderType: role === 'stop' ? 'STP' : 'LMT', qty: order.qty, ownedByDesk: true, bracket: placed.brokerOrderId, tif: 'GTC', ...(role === 'stop' && order.trail ? { trail: order.trail } : {}) });
    this.#orders.push(leg('target', order.target), leg('stop', order.stop));
    if (this.#fills) this.#match(order.symbol);
    this.#emitAccount();
    return placed;
  }

  async closePosition(symbol: string): Promise<PlacedOrder> {
    const held = this.#positions.get(symbol);
    const last = this.lastPrice(symbol);
    if (!held || held.qty === 0 || last === undefined) throw new OrderRefused(t('Aucune position {symbol} à clôturer.', { symbol }));
    const id = `CLOSE-${symbol}-${this.#executions.length + 1}`;
    const close: FakeOrder = { id, symbol, action: held.qty > 0 ? 'SELL' : 'BUY', role: 'target', price: last, qty: Math.abs(held.qty), ownedByDesk: true, bracket: null };
    this.#orders = this.#orders.filter((o) => o.symbol !== symbol || !o.ownedByDesk);
    // On real prices, a market order like any: out of the session it waits for the next one.
    if (this.#market) {
      this.#orders.push({ ...close, orderType: 'MKT', tif: 'DAY' });
      if (this.#fills) this.#match(symbol);
    } else this.#fill(close, last);
    this.#emitAccount();
    return { brokerOrderId: id };
  }

  async cancelOrder(id: string): Promise<void> {
    const order = this.#ownOrder(id);
    // Cancelling an entry takes its stop and target with it, as at IBKR.
    const bracket = order.role === 'entry' ? order.bracket : null;
    this.#orders = this.#orders.filter((o) => o.id !== id && (bracket === null || o.bracket !== bracket));
    this.#emitAccount();
  }

  async changeOrderPrice(id: string, price: number): Promise<void> {
    this.#ownOrder(id).price = price;
    this.#emitAccount();
  }

  async changeOrderQty(id: string, qty: number): Promise<void> {
    this.#ownOrder(id).qty = qty;
    this.#emitAccount();
  }

  #ownOrder(id: string): WorkingOrder {
    const order = this.#orders.find((o) => o.id === id && o.ownedByDesk);
    if (!order) throw new Error(`Ordre introuvable : ${id}`);
    return order;
  }

  async executions(): Promise<BrokerExecution[]> {
    return this.#executions.map((e) => ({ ...e }));
  }

  // The desk's legs the price has reached: entries first, then the stops and targets of the entries filled.
  #match(symbol: string): void {
    const last = this.lastPrice(symbol);
    if (last === undefined) return;
    const desk = (o: WorkingOrder) => o.symbol === symbol && o.ownedByDesk && o.bracket !== null;
    for (const entry of this.#orders.filter((o) => desk(o) && o.role === 'entry')) {
      const type = this.#triggered(entry, this.#entryTypes.get(entry.id) ?? 'LMT', last);
      const at = this.#inSession(entry, type) ? fillPrice(entry, type, last) : null;
      if (at === null) continue;
      this.#fill(entry, at);
      this.#orders = this.#orders.filter((o) => o !== entry);
    }
    for (const leg of this.#orders.filter((o) => desk(o) && o.role !== 'entry')) {
      const waiting = this.#orders.some((o) => o.bracket === leg.bracket && o.role === 'entry');
      if (waiting || !this.#orders.includes(leg)) continue;
      const type = leg.role === 'stop' ? 'STP' : 'LMT';
      const at = this.#inSession(leg, type) ? fillPrice(leg, type, last) : null;
      if (at === null) continue;
      this.#fill(leg, at);
      // Its siblings reduced by what it sold, gone once nothing is left: a bracket's stop and target, of one size, take
      // each other out; a pair's target on part of the position leaves the stop on the rest.
      for (const o of this.#orders) if (o !== leg && o.bracket === leg.bracket) o.qty -= leg.qty;
      this.#orders = this.#orders.filter((o) => o !== leg && (o.bracket !== leg.bracket || o.qty > 0));
    }
    // The desk's orders alone, by their own type.
    for (const single of this.#orders.filter((o) => o.symbol === symbol && o.ownedByDesk && o.bracket === null)) {
      const type = this.#triggered(single, single.orderType ?? 'LMT', last);
      const at = this.#inSession(single, type) ? fillPrice(single, type, last) : null;
      if (at === null) continue;
      this.#fill(single, at);
      this.#orders = this.#orders.filter((o) => o !== single);
    }
  }

  // On real prices, an order trades only on a price of its session, as at IBKR: at the market and the stops in the
  // regular hours, a limit before and after them too when it allows it. Out of it, it waits for the next trade in it:
  // a market order sent on a Sunday fills at Monday's open. The simulated market trades the regular hours alone.
  #inSession(order: FakeOrder, type: OrderType): boolean {
    if (!this.#market) return true;
    const session = this.#market.quote(order.symbol)?.session;
    return session === 'regular' || (order.outsideRth === true && (type === 'LMT' || type === 'STPLMT') && (session === 'pre' || session === 'post'));
  }

  // A stop limit whose stop the price reaches, in its session, becomes its limit and stays so, as at IBKR: past the
  // limit on a gap, it waits there instead of filling at any price.
  #triggered(order: FakeOrder, type: OrderType, last: number): OrderType {
    if (type !== 'STPLMT' || order.limitPrice == null || !this.#inSession(order, type) || (buys(order) ? last < order.price : last > order.price)) return type;
    order.price = order.limitPrice;
    order.orderType = 'LMT';
    delete order.limitPrice;
    if (this.#entryTypes.has(order.id)) this.#entryTypes.set(order.id, 'LMT');
    return 'LMT';
  }

  // The trailing stops of the stock follow the price their distance away, as at IBKR: up under a long, down over a
  // short, never back. A bracket's waits for its entry to fill.
  #trail(symbol: string): void {
    const last = this.lastPrice(symbol);
    const fixture = this.#market ? { minTick: 0.01 } : fixtureOf(symbol);
    if (last === undefined || !fixture) return;
    for (const order of this.#orders) {
      if (order.symbol !== symbol || !order.trail || this.#orders.some((o) => o !== order && o.bracket !== null && o.bracket === order.bracket && o.role === 'entry')) continue;
      const distance = order.trail.unit === 'amount' ? order.trail.value : (last * order.trail.value) / 100;
      const level = roundToTick(buys(order) ? last + distance : last - distance, fixture.minTick);
      if (buys(order) ? level < order.price : level > order.price) order.price = level;
    }
  }

  #fill(order: FakeOrder, price: number): void {
    const signed = buys(order) ? order.qty : -order.qty;
    const currency = this.#currencyOf(order.symbol);
    const fxToBase = this.#market ? 1 : fxRate(this.#account.fxToBase, currency);
    // On real prices, IBKR's fixed pricing on US stocks, as the lab's; the simulated market keeps its flat fee.
    const commission = this.#market ? commissionOf(order.qty, price) : COMMISSION;
    this.#settle(order.symbol, signed, price, fxToBase, commission);
    const n = this.#executions.length + 1;
    this.#executions.push({
      execId: `${order.id}.${n}`,
      permId: n,
      orderRef: this.#refs.get(order.bracket ?? order.id) ?? null,
      symbol: order.symbol,
      currency,
      side: order.action,
      qty: order.qty,
      price,
      executedAt: this.#now(),
      fxToBase,
      commission,
    });
  }

  // A fill on the position, and on real prices on the cash and the gains taken too.
  #settle(symbol: string, signed: number, price: number, fxToBase: number, commission: number): void {
    const held = this.#positions.get(symbol) ?? { qty: 0, avgCost: 0 };
    const closed = held.qty !== 0 && Math.sign(signed) !== Math.sign(held.qty) ? Math.min(Math.abs(signed), Math.abs(held.qty)) : 0;
    this.#realized += closed * (price - held.avgCost) * Math.sign(held.qty) * fxToBase - commission;
    this.#cash -= signed * price * fxToBase + commission;
    const next = applyFill(held, signed, price);
    if (next.qty === 0) this.#positions.delete(symbol);
    else this.#positions.set(symbol, next);
  }

  #currencyOf(symbol: string) {
    return this.#market ? 'USD' : fixtureOf(symbol)!.currency;
  }

  // A real last price: the orders it reaches fill, the trailing stops follow, the pages get it; the account moves when
  // the stock is held or has an order.
  #priced(quote: Quote): void {
    // Held or ordered before the fills: an order filled to the last share still moves the account.
    const concerned = this.#positions.has(quote.symbol) || this.#orders.some((o) => o.symbol === quote.symbol);
    this.#lastPrice.delete(quote.symbol);
    this.#trail(quote.symbol);
    if (this.#fills) this.#match(quote.symbol);
    for (const listener of this.#quoteListeners) listener(quote);
    if (concerned) this.#emitAccount();
  }

  // The account on real prices, from its cash and its positions at their last price (unknown while one has none).
  // ponytail: a cash account without margin; its day P&L is the desk's own, counted on the value (day-pnl.ts).
  #realAccount(positions: BrokerAccount['positions'], orders: BrokerAccount['orders'], market: RealMarket): BrokerAccount {
    const fxToBase = { USD: 1 };
    const value = positions.reduce((sum, p) => sum + p.qty * p.marketPrice, 0);
    const nav = this.#cash + value;
    const unrealizedPnl = positions.reduce((sum, p) => sum + p.qty * (p.marketPrice - p.avgCost), 0);
    return {
      mode: 'paper',
      simulated: true,
      connected: true,
      baseCurrency: 'USD',
      nav,
      grossPositionValue: positions.reduce((sum, p) => sum + Math.abs(p.qty * p.marketPrice), 0),
      dayPnl: 0,
      openRiskPct: openRiskPct(positions, activeStops(orders), fxToBase, nav),
      marginCushion: 1,
      balances: { cash: this.#cash, buyingPower: this.#cash, availableFunds: this.#cash, excessLiquidity: nav, initMargin: 0, maintMargin: 0, unrealizedPnl, realizedPnl: this.#realized, accruedCash: 0 },
      cashByCurrency: [{ currency: 'USD', amount: this.#cash, base: this.#cash }],
      fxToBase,
      positions,
      orders,
      feed: market.state(),
    };
  }

  #seriesFor(symbol: string, period: Period) {
    const key = seriesKey(symbol, period);
    const existing = this.#series.get(key);
    if (existing) return existing;
    const fixture = fixtureOf(symbol);
    if (!fixture) return undefined;
    const bars = history(fixture, period, this.#now());
    const last = this.#lastPrice.get(symbol);
    if (last !== undefined) {
      const bar = bars[bars.length - 1]!;
      Object.assign(bar, { close: last, high: Math.max(bar.high, last), low: Math.min(bar.low, last) });
    } else {
      this.#lastPrice.set(symbol, fixture.price);
    }
    const series = { fixture, period, bars };
    this.#series.set(key, series);
    return series;
  }

  #tick(tickMs: number): void {
    const now = this.#now();
    for (const symbol of this.#followed) {
      const fixture = fixtureOf(symbol);
      if (fixture && !this.#lastPrice.has(symbol)) this.#lastPrice.set(symbol, fixture.price);
    }
    for (const [symbol, price] of this.#lastPrice) {
      const fixture = fixtureOf(symbol)!;
      const sigma = fixture.dailyVol * Math.sqrt(tickMs / (MINUTES_PER_SESSION * MINUTE_MS));
      this.#lastPrice.set(symbol, roundToTick(price * Math.exp(gaussian(this.#next) * sigma), fixture.minTick));
      this.#trail(symbol);
      if (this.#fills) this.#match(symbol);
    }
    // A bar opens on its market's calendar only: closed (a night, a weekend), the prices still move, for the simulation
    // to stay alive, and the last session's bar takes them.
    for (const [key, series] of this.#series) {
      const price = this.#lastPrice.get(series.fixture.symbol)!;
      const bars = series.bars;
      let bar = bars[bars.length - 1]!;
      const time = barTimes(series.fixture, series.period, now, 1)[0]!;
      if (time > bar.time) {
        bar = {
          time,
          open: bar.close,
          high: Math.max(bar.close, price),
          low: Math.min(bar.close, price),
          close: price,
          volume: 0,
        };
        bars.push(bar);
      }
      bar.close = price;
      bar.high = Math.max(bar.high, price);
      bar.low = Math.min(bar.low, price);
      bar.volume += Math.round(series.fixture.minuteVolume * (tickMs / MINUTE_MS) * (SIMULATION.tickVolumeFloor + this.#next()));
      for (const listener of this.#barListeners.get(key) ?? []) listener({ ...bar });
    }
    for (const symbol of this.#followed) {
      const quote = this.quote(symbol);
      if (quote) for (const listener of this.#quoteListeners) listener(quote);
    }
    if (++this.#ticks % SIMULATION.accountEveryTicks === 0) {
      const delta = Math.round(gaussian(this.#next) * SIMULATION.accountNoise);
      this.#account.dayPnl += delta;
      this.#account.nav += delta;
      this.#emitAccount();
    }
  }

  // Every change of the orders ends here: on real prices, the book kept when it changed.
  #emitAccount(): void {
    this.#keepBook();
    for (const listener of this.#accountListeners) listener(this.account());
  }

  #keepBook(): void {
    if (!this.#book) return;
    const working = (id: string) => this.#orders.some((o) => o.id === id || o.bracket === id || o.id.startsWith(`${id}-`));
    const book: SimBook = {
      orders: this.#orders,
      entryTypes: [...this.#entryTypes].filter(([id]) => working(id)),
      refs: [...this.#refs].filter(([id]) => working(id)),
      placed: [...this.#placed].filter(([, placed]) => working(placed.brokerOrderId)),
    };
    const text = JSON.stringify(book);
    if (text === this.#written) return;
    this.#book.write(book);
    this.#written = text;
  }
}
