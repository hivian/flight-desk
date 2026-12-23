import { futureRoots } from '../../../shared/index-futures.ts';
import { activeStops, fxRate, roundToTick } from '../../../shared/risk.ts';
import { applyFill, roleOf } from '../../../shared/orders.ts';
import { continuousRoot, isIsin, type ScanCode, type ScanMarket, type ScanRow, type Bar, type BrokerAccount, type Currency, type Instrument, type OpenPosition, type OrderType, type Period, type PlanLevel, type Preset, type Quote, type SymbolMatch, type WorkingOrder, type ChartSession } from '../../../shared/schemas.ts';
import type { WatchItem } from '../../../shared/schemas.ts';
import { type ExitPair, OrderRefused, type BracketOrder, type BrokerExecution, type BrokerGateway, type PlacedOrder, type SingleOrder } from '../broker/gateway.ts';
import { foldedPage, foldOf, onFoldedBar } from '../broker/folded-bars.ts';
import { openRiskPct } from '../broker/ibkr-mapping.ts';
import { isPreset } from '../../../shared/periods.ts';
import { barTimes, generatedBars, minuteVolumeOf, pageOf, priceOf, quoteWalk, tickOf } from './generated-market.ts';
import { t } from '../../../shared/i18n.ts';

const MAX_MATCHES = 12;
// Its value wanders with the prices: every fifth tick, by a few euros.
const ACCOUNT_EVERY_TICKS = 5;
const ACCOUNT_NOISE = 12;
// The exchange of each scanned market, as the double's contracts name it: none of them trades at Xetra nor in Hong Kong.
const SCANNED_EXCHANGE: Record<ScanMarket, string> = { US: 'NASDAQ', PARIS: 'Euronext', XETRA: 'IBIS', HK: 'SEHK' };

// The showcase's seed records the fills that opened them, so that Trades shows them as the broker holds them.
const POSITIONS: Pick<OpenPosition, 'symbol' | 'qty' | 'avgCost'>[] = [
  { symbol: 'AAPL', qty: 20, avgCost: 182.4 },
  { symbol: 'AIR', qty: 30, avgCost: 149.8 },
  // A short, for the orders that buy one back; on a stock no bracket of the suites trades.
  { symbol: 'SAN', qty: -30, avgCost: 94.2 },
];

// Placed elsewhere (TWS, mobile): shown, never changed by the desk.
// The double's own orders always have a price: it fills an order at the market at once.
type FakeOrder = WorkingOrder & { price: number };

const ORDERS: FakeOrder[] = [
  { id: 'SIM-AAPL-STOP', symbol: 'AAPL', action: 'SELL', role: 'stop', price: 178, qty: 20, ownedByDesk: false, bracket: null },
  { id: 'SIM-AAPL-TARGET', symbol: 'AAPL', action: 'SELL', role: 'target', price: 196, qty: 20, ownedByDesk: false, bracket: null },
  // Under every low the demo history prints: a desk stop within the candles is always the lowest line.
  { id: 'SIM-AIR-STOP', symbol: 'AIR', action: 'SELL', role: 'stop', price: 140, qty: 30, ownedByDesk: false, bracket: null },
  { id: 'SIM-SAN-STOP', symbol: 'SAN', action: 'BUY', role: 'stop', price: 97, qty: 30, ownedByDesk: false, bracket: null },
  { id: 'SIM-NVDA-ENTRY', symbol: 'NVDA', action: 'BUY', role: 'entry', price: 112, qty: 50, ownedByDesk: false, bracket: null },
];

// The contracts IBKR would answer: those listed from the start, then those the search finds, followed once asked for.
type Contract = { symbol: string; name: string; currency: Currency; exchange: string; isin?: string };
const LISTED: Contract[] = [
  { symbol: 'AAPL', name: 'Apple', currency: 'USD', exchange: 'NASDAQ' },
  { symbol: 'NVDA', name: 'Nvidia', currency: 'USD', exchange: 'NASDAQ' },
  { symbol: 'MSFT', name: 'Microsoft', currency: 'USD', exchange: 'NASDAQ' },
  { symbol: 'ASML', name: 'ASML Holding', currency: 'EUR', exchange: 'Euronext' },
  { symbol: 'AIR', name: 'Airbus', currency: 'EUR', exchange: 'Euronext', isin: 'NL0000235190' },
  { symbol: 'TTE', name: 'TotalEnergies', currency: 'EUR', exchange: 'Euronext' },
];
export const CONTRACTS: Contract[] = [
  ...LISTED,
  { symbol: 'MC', name: 'LVMH', currency: 'EUR', exchange: 'Euronext' },
  { symbol: 'SAN', name: 'Sanofi', currency: 'EUR', exchange: 'Euronext' },
  { symbol: 'BNP', name: 'BNP Paribas', currency: 'EUR', exchange: 'Euronext' },
  { symbol: 'TSLA', name: 'Tesla', currency: 'USD', exchange: 'NASDAQ' },
  { symbol: 'AMZN', name: 'Amazon.com', currency: 'USD', exchange: 'NASDAQ' },
  { symbol: 'META', name: 'Meta Platforms', currency: 'USD', exchange: 'NASDAQ' },
  { symbol: 'NQ1!', name: 'Nasdaq 100, continu', currency: 'USD', exchange: 'CME' },
  { symbol: 'ES1!', name: 'S&P 500, continu', currency: 'USD', exchange: 'CME' },
  { symbol: 'SPX.IND', name: 'S&P 500 Stock Index (indice)', currency: 'USD', exchange: 'CBOE' },
  { symbol: 'BTC.USD', name: 'Bitcoin', currency: 'USD', exchange: 'ZEROHASH' },
];

// Its prices live, as an IBKR account with its market data subscriptions gives them: the orders at the market go.
const toInstrument = ({ symbol, name, currency, exchange, isin }: Contract): Instrument => ({
  symbol,
  name,
  currency,
  exchange,
  isin: isin ?? null,
  minTick: tickOf(symbol),
  tickBands: [{ lowEdge: 0, increment: tickOf(symbol) }],
  quotes: 'realtime',
});

// A fill's commission, in the base currency.
const COMMISSION = 2;

const buys = (order: Pick<FakeOrder, 'action'>) => order.action === 'BUY';
// Where an order fills against the last price, by its type: a limit at its price or better once reached, a
// stop or a market order at the last price; null while the price has not reached it. A stop limit is a limit once its
// stop is reached (#triggered); one without a limit fills as a stop.
function fillPrice(order: Pick<FakeOrder, 'price' | 'action'>, type: OrderType, last: number): number | null {
  if (type === 'MKT') return last;
  const buying = buys(order);
  const reached = (type === 'LMT') === buying ? last <= order.price : last >= order.price;
  if (!reached) return null;
  return type === 'STP' || type === 'STPLMT' ? last : buying ? Math.min(order.price, last) : Math.max(order.price, last);
}
const contractOf = (symbol: string) => CONTRACTS.find((c) => c.symbol === symbol);

// The tests' IBKR: an account in euros with its margin, its cash and its rates to the base, positions and orders placed
// elsewhere, US, Paris and other contracts, on the tests' generated market (generated-market.ts).
// fills: the desk's brackets fill as the price reaches them, as at IBKR: a limit entry at its price or better, a stop or
// market entry at the market; then its stop at the market once touched, or its target at its price or better, the
// other one cancelled with it; an order alone by its type. Off, nothing fills (the interface tests' broker).
type Options = { now?: () => number; tickMs?: number; fills?: boolean };

export class IbkrDouble implements BrokerGateway {
  #now: () => number;
  #walk = quoteWalk();
  #series = new Map<string, { symbol: string; period: Preset; bars: Bar[] }>();
  #lastPrice = new Map<string, number>();
  #barListeners = new Map<string, Set<(bar: Bar) => void>>();
  #accountListeners = new Set<(account: BrokerAccount) => void>();
  #placed = new Map<string, PlacedOrder>();
  #orders: FakeOrder[] = ORDERS.map((order) => ({ ...order }));
  #ticks = 0;
  // The contracts listed, and whatever is held: a position is followed whether it is listed or not, as at IBKR.
  #followed = new Set([...LISTED.map((c) => c.symbol), ...POSITIONS.map((p) => p.symbol)]);
  #quoteListeners = new Set<(quote: Quote) => void>();
  #previousClose = new Map<string, number | null>();
  #fills: boolean;
  #positions = new Map(POSITIONS.map((p) => [p.symbol, { qty: p.qty, avgCost: p.avgCost }]));
  #executions: BrokerExecution[] = [];
  // Of the desk's brackets: the entry's order type, the reference every leg carries.
  #entryTypes = new Map<string, OrderType>();
  #refs = new Map<string, string>();
  #idPrefix = 'SIM';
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

  constructor({ now = Date.now, tickMs = 1000, fills = false }: Options = {}) {
    this.#now = now;
    this.#fills = fills;
    if (tickMs > 0) setInterval(() => this.#tick(tickMs), tickMs).unref();
  }

  close(): void {}

  instruments(): Instrument[] {
    return CONTRACTS.filter((c) => this.#followed.has(c.symbol)).map(toInstrument);
  }

  async searchSymbols(query: string): Promise<SymbolMatch[]> {
    const wanted = query.trim().toUpperCase();
    const futures = futureRoots(query);
    return CONTRACTS.filter((c) => (isIsin(wanted) ? c.isin === wanted : c.symbol.startsWith(wanted) || c.name.toUpperCase().includes(wanted) || futures.includes(continuousRoot(c.symbol) ?? '')))
      .slice(0, MAX_MATCHES)
      .map(({ symbol, name, currency, exchange }) => ({ symbol, name, currency, exchange }));
  }

  // IBKR's scanner on the generated market: the contracts of that market, by the day's change or by their volume.
  async scan(code: ScanCode, market: ScanMarket): Promise<ScanRow[]> {
    const change = (symbol: string) => {
      const quote = this.quote(symbol);
      return quote?.previousClose ? quote.last / quote.previousClose - 1 : 0;
    };
    const order: Record<ScanCode, (symbol: string) => number> = {
      TOP_PERC_GAIN: (symbol) => -change(symbol),
      TOP_PERC_LOSE: (symbol) => change(symbol),
      MOST_ACTIVE: (symbol) => -minuteVolumeOf(symbol) * priceOf(symbol),
      HOT_BY_VOLUME: (symbol) => -minuteVolumeOf(symbol),
      HIGH_VS_52W_HL: (symbol) => -change(symbol),
      LOW_VS_52W_HL: (symbol) => change(symbol),
    };
    return CONTRACTS.filter((c) => c.exchange === SCANNED_EXCHANGE[market])
      .sort((a, b) => order[code](a.symbol) - order[code](b.symbol))
      .map(({ symbol, name, currency, exchange }, i) => ({ rank: i + 1, symbol, name, currency, exchange }));
  }

  async follow(item: WatchItem): Promise<Instrument> {
    const contract = CONTRACTS.find((c) => c.symbol === item.symbol && c.currency === item.currency);
    if (!contract) throw new Error(`Contrat introuvable ou hors EUR/USD : ${item.symbol}`);
    this.#followed.add(contract.symbol);
    return toInstrument(contract);
  }

  unfollow(symbol: string): void {
    this.#followed.delete(symbol);
  }

  quoteOnly(): void {}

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
    return this.#lastPrice.get(symbol) ?? (contractOf(symbol) && priceOf(symbol));
  }

  // One session only: the generated market trades its hours, extended ones included.
  async bars(symbol: string, period: Period, to?: number, _session?: ChartSession): Promise<Bar[]> {
    if (!isPreset(period)) return foldedPage(this, symbol, foldOf(period), to);
    const series = this.#seriesFor(symbol, period);
    return series ? pageOf(series.bars, to) : [];
  }

  onBar(symbol: string, period: Period, listener: (bar: Bar) => void, _session?: ChartSession): () => void {
    if (!isPreset(period)) return onFoldedBar(this, symbol, foldOf(period), listener);
    this.#seriesFor(symbol, period);
    const key = `${symbol}|${period}`;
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
    return () => this.#quoteListeners.delete(listener);
  }

  quote(symbol: string): Quote | undefined {
    const last = this.lastPrice(symbol);
    if (!contractOf(symbol) || last === undefined) return undefined;
    if (!this.#previousClose.has(symbol)) this.#previousClose.set(symbol, generatedBars(symbol, '1D', this.#now()).at(-2)?.close ?? null);
    return { symbol, last, previousClose: this.#previousClose.get(symbol) ?? null, session: 'regular' };
  }

  // An order already placed under this ref is answered as it was: a resend is no second order.
  #placedUnder(ref: string, symbol: string): [PlacedOrder, boolean] {
    const existing = this.#placed.get(ref);
    if (existing) return [existing, false];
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
    // At the market: filled at once at the last price, as the generated market has no queue.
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
    this.#fill(close, last);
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
      const at = fillPrice(entry, type, last);
      if (at === null) continue;
      this.#fill(entry, at);
      this.#orders = this.#orders.filter((o) => o !== entry);
    }
    for (const leg of this.#orders.filter((o) => desk(o) && o.role !== 'entry')) {
      const waiting = this.#orders.some((o) => o.bracket === leg.bracket && o.role === 'entry');
      if (waiting || !this.#orders.includes(leg)) continue;
      const type = leg.role === 'stop' ? 'STP' : 'LMT';
      const at = fillPrice(leg, type, last);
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
      const at = fillPrice(single, type, last);
      if (at === null) continue;
      this.#fill(single, at);
      this.#orders = this.#orders.filter((o) => o !== single);
    }
  }

  // A stop limit whose stop the price reaches, in its session, becomes its limit and stays so, as at IBKR: past the
  // limit on a gap, it waits there instead of filling at any price.
  #triggered(order: FakeOrder, type: OrderType, last: number): OrderType {
    if (type !== 'STPLMT' || order.limitPrice == null || (buys(order) ? last < order.price : last > order.price)) return type;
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
    if (last === undefined || !contractOf(symbol)) return;
    for (const order of this.#orders) {
      if (order.symbol !== symbol || !order.trail || this.#orders.some((o) => o !== order && o.bracket !== null && o.bracket === order.bracket && o.role === 'entry')) continue;
      const distance = order.trail.unit === 'amount' ? order.trail.value : (last * order.trail.value) / 100;
      const level = roundToTick(buys(order) ? last + distance : last - distance, tickOf(symbol));
      if (buys(order) ? level < order.price : level > order.price) order.price = level;
    }
  }

  #fill(order: FakeOrder, price: number): void {
    const signed = buys(order) ? order.qty : -order.qty;
    const currency = this.#currencyOf(order.symbol);
    const fxToBase = fxRate(this.#account.fxToBase, currency);
    const commission = COMMISSION;
    this.#settle(order.symbol, signed, price);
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

  #settle(symbol: string, signed: number, price: number): void {
    const held = this.#positions.get(symbol) ?? { qty: 0, avgCost: 0 };
    const next = applyFill(held, signed, price);
    if (next.qty === 0) this.#positions.delete(symbol);
    else this.#positions.set(symbol, next);
  }

  #currencyOf(symbol: string) {
    return contractOf(symbol)!.currency;
  }

  #seriesFor(symbol: string, period: Preset) {
    const key = `${symbol}|${period}`;
    const existing = this.#series.get(key);
    if (existing) return existing;
    if (!contractOf(symbol)) return undefined;
    const bars = generatedBars(symbol, period, this.#now());
    const last = this.#lastPrice.get(symbol);
    if (last !== undefined) {
      const bar = bars[bars.length - 1]!;
      Object.assign(bar, { close: last, high: Math.max(bar.high, last), low: Math.min(bar.low, last) });
    } else {
      this.#lastPrice.set(symbol, priceOf(symbol));
    }
    const series = { symbol, period, bars };
    this.#series.set(key, series);
    return series;
  }

  #tick(tickMs: number): void {
    const now = this.#now();
    for (const symbol of this.#followed) {
      if (contractOf(symbol) && !this.#lastPrice.has(symbol)) this.#lastPrice.set(symbol, priceOf(symbol));
    }
    for (const [symbol, price] of this.#lastPrice) {
      this.#lastPrice.set(symbol, this.#walk.step(symbol, price, tickMs));
      this.#trail(symbol);
      if (this.#fills) this.#match(symbol);
    }
    // A bar opens on its market's calendar only: closed (a night, a weekend), the prices still move, for the desk to
    // stay alive, and the last session's bar takes them.
    for (const [key, series] of this.#series) {
      const price = this.#lastPrice.get(series.symbol)!;
      const bars = series.bars;
      let bar = bars[bars.length - 1]!;
      const time = barTimes(series.symbol, series.period, now, 1)[0]!;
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
      bar.volume += this.#walk.volume(series.symbol, tickMs);
      for (const listener of this.#barListeners.get(key) ?? []) listener({ ...bar });
    }
    for (const symbol of this.#followed) {
      const quote = this.quote(symbol);
      if (quote) for (const listener of this.#quoteListeners) listener(quote);
    }
    if (++this.#ticks % ACCOUNT_EVERY_TICKS === 0) {
      const delta = this.#walk.noise(ACCOUNT_NOISE);
      this.#account.dayPnl += delta;
      this.#account.nav += delta;
      this.#emitAccount();
    }
  }

  #emitAccount(): void {
    for (const listener of this.#accountListeners) listener(this.account());
  }
}
