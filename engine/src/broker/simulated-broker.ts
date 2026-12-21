import { activeStops, roundToTick } from '../../../shared/risk.ts';
import { applyFill, roleOf } from '../../../shared/orders.ts';
import { commissionOf } from '../lab/ledger.ts';
import type { AlpacaMarket } from './alpaca-market.ts';
import type { ScanCode, ScanMarket, ScanRow, Bar, BrokerAccount, Instrument, OrderType, Period, PlanLevel, Quote, SymbolMatch, WorkingOrder, ChartSession, WatchItem } from '../../../shared/schemas.ts';
import { type ExitPair, OrderRefused, type BracketOrder, type BrokerExecution, type BrokerGateway, type PlacedOrder, type SingleOrder } from './gateway.ts';
import { openRiskPct } from './ibkr-mapping.ts';
import { t } from '../../../shared/i18n.ts';
import type { UsIsins } from '../fundamentals/us-isins.ts';
import { formatMoney } from '../../../shared/format.ts';

// The Simulation's broker: its orders matched on the real US market's last prices (Alpaca, 15 minutes late), its fills
// kept in its journal, its cash and positions rebuilt from them. Read-only on Alpaca: nothing goes to its trading API.

// Its own orders always have a price: a market order the last one when placed, filled at the next trade of its session.
type SimOrder = WorkingOrder & { price: number };

// The orders still working and what the fills need of them, kept across restarts and account switches: the positions
// come back from the journal, the orders from here.
export type SimBook = { orders: SimOrder[]; entryTypes: [string, OrderType][]; refs: [string, string][]; placed: [string, PlacedOrder][] };
export type SimBookStore = { read: () => SimBook | null; write: (book: SimBook) => void };
export type SimMarket = Pick<AlpacaMarket, 'instruments' | 'follow' | 'followAll' | 'unfollow' | 'search' | 'scan' | 'bars' | 'onBar' | 'quote' | 'onQuote' | 'onState' | 'quoteOnly' | 'state' | 'close'>;
// journal: its fills kept from before, rebuilt on the account; book: its working orders; isins: the ISINs its stocks'
// reports and statements are asked by, Alpaca naming none.
type Options = { market: SimMarket; now?: () => number; journal?: readonly BrokerExecution[]; book?: SimBookStore; isins?: UsIsins };

// The account starts with this cash, in dollars: the market it trades is American.
export const SIM_CASH_USD = 50_000;
// Alpaca's prices are in cents.
const MIN_TICK = 0.01;
// A margin account under Reg T, as IBKR applies it to stocks: half of a position's value to open it (initial margin,
// two dollars of stock for one of equity), a quarter of a long's value to keep it, 30 % of a short's (maintenance).
// ponytail: no forced liquidation past the maintenance, no interest on the loan nor fee to borrow shares, no 4× day
// trading power; add them if the Simulation is to teach them.
const INITIAL_MARGIN = 0.5;
const MAINTENANCE = { long: 0.25, short: 0.3 };
const maintenanceOf = (qty: number, value: number) => (qty > 0 ? MAINTENANCE.long : MAINTENANCE.short) * Math.abs(value);

const buys = (order: Pick<SimOrder, 'action'>) => order.action === 'BUY';
// Where an order fills against the last price, by its type: a limit at its price or better once reached, a stop or a
// market order at the last price; null while the price has not reached it. A stop limit is a limit once its stop is
// reached (#triggered); one without a limit fills as a stop.
function fillPrice(order: Pick<SimOrder, 'price' | 'action'>, type: OrderType, last: number): number | null {
  if (type === 'MKT') return last;
  const buying = buys(order);
  const reached = (type === 'LMT') === buying ? last <= order.price : last >= order.price;
  if (!reached) return null;
  return type === 'STP' || type === 'STPLMT' ? last : buying ? Math.min(order.price, last) : Math.max(order.price, last);
}

// The desk's brackets fill as the price reaches them, as at IBKR: a limit entry at its price or better, a stop or market
// entry at the market; then its stop at the market once touched, or its target at its price or better, the other one
// cancelled with it; an order alone by its type.
export class SimulatedBroker implements BrokerGateway {
  #now: () => number;
  #market: SimMarket;
  #accountListeners = new Set<(account: BrokerAccount) => void>();
  #quoteListeners = new Set<(quote: Quote) => void>();
  #placed: Map<string, PlacedOrder>;
  #orders: SimOrder[];
  #positions = new Map<string, { qty: number; avgCost: number }>();
  #executions: BrokerExecution[];
  // Of the desk's brackets: the entry's order type, the reference every leg carries.
  #entryTypes: Map<string, OrderType>;
  #refs: Map<string, string>;
  // The cash and the gains taken, as the fills leave them; the ids of this run apart from the last one's.
  #cash = SIM_CASH_USD;
  #realized = 0;
  #idPrefix: string;
  #book: SimBookStore | null;
  #isins: UsIsins | null;
  #written = '';

  constructor({ market, now = Date.now, journal = [], book, isins }: Options) {
    this.#now = now;
    this.#isins = isins ?? null;
    this.#market = market;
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
  }

  close(): void {
    this.#market.close();
  }

  instruments(): Instrument[] {
    const isins = this.#isins;
    return isins ? this.#market.instruments().map((i) => ({ ...i, isin: i.isin ?? isins.known(i.symbol) })) : this.#market.instruments();
  }

  async isinFor(symbol: string): Promise<string | null> {
    return this.#isins?.resolve(symbol) ?? null;
  }

  async searchSymbols(query: string): Promise<SymbolMatch[]> {
    return this.#market.search(query, this.#market.instruments().filter((i) => i.quotes === 'alpaca'));
  }

  async scan(code: ScanCode, market: ScanMarket): Promise<ScanRow[]> {
    return this.#market.scan(code, market);
  }

  async follow(item: WatchItem): Promise<Instrument> {
    return this.#market.follow(item);
  }

  unfollow(symbol: string): void {
    this.#market.unfollow(symbol);
  }

  // The stocks quoted, in the desk's order: the first ones go on Alpaca's stream.
  quoteOnly(symbols: ReadonlySet<string>): void {
    this.#market.quoteOnly(symbols);
  }

  account(): BrokerAccount {
    const positions = [...this.#positions].map(([symbol, { qty, avgCost }]) => ({ symbol, qty, avgCost, currency: 'USD' as const, marketPrice: this.lastPrice(symbol) ?? Number.NaN, tracked: true }));
    const orders = this.#orders.map((o) => ({ ...o }));
    return this.#accountOf(positions, orders);
  }

  lastPrice(symbol: string): number | undefined {
    return this.#market.quote(symbol)?.last;
  }

  async bars(symbol: string, period: Period, to?: number, session?: ChartSession): Promise<Bar[]> {
    return this.#market.bars(symbol, period, to, session);
  }

  // The S&P 500 by its ETF: the market has no index.
  benchmarkBars(): Promise<Bar[]> {
    return this.#market.bars('SPY', '1D');
  }

  onBar(symbol: string, period: Period, listener: (bar: Bar) => void, session?: ChartSession): () => void {
    return this.#market.onBar(symbol, period, listener, session);
  }

  onAccount(listener: (account: BrokerAccount) => void): () => void {
    this.#accountListeners.add(listener);
    return () => this.#accountListeners.delete(listener);
  }

  onQuote(listener: (quote: Quote) => void): () => void {
    this.#quoteListeners.add(listener);
    // The last ones read so far at once: the stream only tells the trades from now on.
    for (const instrument of this.#market.instruments()) {
      const quote = this.quote(instrument.symbol);
      if (quote) listener(quote);
    }
    return () => this.#quoteListeners.delete(listener);
  }

  quote(symbol: string): Quote | undefined {
    return this.#market.quote(symbol);
  }

  // An order already placed under this ref is answered as it was: a resend is no second order. None on a stock the
  // market does not price: nothing would ever fill it.
  #placedUnder(ref: string, symbol: string): [PlacedOrder, boolean] {
    const existing = this.#placed.get(ref);
    if (existing) return [existing, false];
    if (this.lastPrice(symbol) === undefined) throw new OrderRefused(t('Pas de cours pour {symbol}.', { symbol }));
    const placed = { brokerOrderId: `${this.#idPrefix}-${this.#placed.size + 1}-${symbol}` };
    this.#placed.set(ref, placed);
    return [placed, true];
  }

  async placeBracket(order: BracketOrder): Promise<PlacedOrder> {
    if (!this.#placed.has(order.ref)) this.#checkMargin(order.symbol, order.side === 'LONG' ? 'BUY' : 'SELL', order.qty, order.orderType === 'MKT' ? null : order.entry);
    const [placed, fresh] = this.#placedUnder(order.ref, order.symbol);
    if (!fresh) return placed;
    const [open, close] = order.side === 'LONG' ? (['BUY', 'SELL'] as const) : (['SELL', 'BUY'] as const);
    const leg = (role: PlanLevel, action: WorkingOrder['action']): SimOrder => ({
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
    this.#match(order.symbol);
    this.#emitAccount();
    return placed;
  }

  async placeSingle(order: SingleOrder): Promise<PlacedOrder> {
    if (!this.#placed.has(order.ref)) this.#checkMargin(order.symbol, order.action, order.qty, order.price);
    const [placed, fresh] = this.#placedUnder(order.ref, order.symbol);
    if (!fresh) return placed;
    const role = roleOf(this.#positions.get(order.symbol)?.qty ?? 0, order.action, order.orderType);
    // With a stop or a target attached, a bracket of its own: they work once it fills.
    const bracket = order.stop != null || order.target != null ? placed.brokerOrderId : null;
    const id = bracket === null ? placed.brokerOrderId : `${placed.brokerOrderId}-entry`;
    const legs = (['target', 'stop'] as const).flatMap((leg): SimOrder[] => {
      const price = order[leg];
      if (price == null) return [];
      const exit = order.action === 'BUY' ? 'SELL' : 'BUY';
      return [{ id: `${placed.brokerOrderId}-${leg}`, symbol: order.symbol, action: exit, role: leg, price, orderType: leg === 'stop' ? 'STP' : 'LMT', qty: order.qty, ownedByDesk: true, bracket, tif: 'GTC', ...(order.outsideRth && leg === 'target' ? { outsideRth: true } : {}) }];
    });
    this.#refs.set(placed.brokerOrderId, order.ref);
    // At the market: it waits for the session, as at a broker, and fills at its first trade. #placedUnder made sure of
    // a last price.
    const entry: SimOrder =
      order.price === null
        ? { id, symbol: order.symbol, action: order.action, role, price: this.lastPrice(order.symbol)!, orderType: 'MKT', qty: order.qty, ownedByDesk: true, bracket, tif: order.tif ?? 'DAY' }
        : { id, symbol: order.symbol, action: order.action, role, price: order.price, orderType: order.orderType, qty: order.qty, ownedByDesk: true, bracket, tif: order.tif ?? 'GTC', ...(order.trail ? { trail: order.trail } : {}), ...(order.outsideRth && (order.orderType === 'LMT' || order.orderType === 'STPLMT') ? { outsideRth: true } : {}), ...(order.orderType === 'STPLMT' && order.limitPrice != null ? { limitPrice: order.limitPrice } : {}) };
    this.#orders.push(entry, ...legs);
    if (bracket !== null) this.#entryTypes.set(id, entry.orderType ?? 'LMT');
    this.#match(order.symbol);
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
    const leg = (role: 'stop' | 'target', price: number): SimOrder => ({ id: `${placed.brokerOrderId}-${role}`, symbol: order.symbol, action: order.action, role, price, orderType: role === 'stop' ? 'STP' : 'LMT', qty: order.qty, ownedByDesk: true, bracket: placed.brokerOrderId, tif: 'GTC', ...(role === 'stop' && order.trail ? { trail: order.trail } : {}) });
    this.#orders.push(leg('target', order.target), leg('stop', order.stop));
    this.#match(order.symbol);
    this.#emitAccount();
    return placed;
  }

  // A market order like any: out of the session it waits for the next one.
  async closePosition(symbol: string): Promise<PlacedOrder> {
    const held = this.#positions.get(symbol);
    const last = this.lastPrice(symbol);
    if (!held || held.qty === 0 || last === undefined) throw new OrderRefused(t('Aucune position {symbol} à clôturer.', { symbol }));
    const id = `CLOSE-${symbol}-${this.#executions.length + 1}`;
    this.#orders = this.#orders.filter((o) => o.symbol !== symbol || !o.ownedByDesk);
    this.#orders.push({ id, symbol, action: held.qty > 0 ? 'SELL' : 'BUY', role: 'target', price: last, qty: Math.abs(held.qty), ownedByDesk: true, bracket: null, orderType: 'MKT', tif: 'DAY' });
    this.#match(symbol);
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

  // Reg T's check as an order comes in, as IBKR makes it: the initial margin of what the account would hold, this order
  // and the desk's other entries waiting filled, within its value. An order that only takes a position down goes
  // whatever the margin, a maintenance breached included; one that adds to it waits for the margin to allow it.
  // ponytail: checked when placed, not again as it fills.
  #checkMargin(symbol: string, action: 'BUY' | 'SELL', qty: number, price: number | null): void {
    // No price, no order at all: #placedUnder says so.
    if (this.lastPrice(symbol) === undefined) return;
    const signed = (side: 'BUY' | 'SELL', size: number) => (side === 'BUY' ? size : -size);
    const held = this.#positions.get(symbol)?.qty ?? 0;
    const after = held + signed(action, qty);
    if (held > 0 ? after >= 0 && after < held : held < 0 ? after <= 0 && after > held : false) return;
    const holding = new Map([...this.#positions].map(([s, p]) => [s, { qty: p.qty, price: this.lastPrice(s) ?? Number.NaN }]));
    const add = (s: string, side: 'BUY' | 'SELL', size: number, at: number) => {
      const was = holding.get(s);
      holding.set(s, { qty: (was?.qty ?? 0) + signed(side, size), price: was?.price ?? at });
    };
    for (const entry of this.#orders.filter((o) => o.ownedByDesk && o.role === 'entry')) add(entry.symbol, entry.action, entry.qty, entry.price);
    add(symbol, action, qty, price ?? this.lastPrice(symbol) ?? Number.NaN);
    const margin = INITIAL_MARGIN * [...holding.values()].reduce((sum, p) => sum + Math.abs(p.qty * p.price), 0);
    const { nav } = this.account();
    if (!(margin <= nav)) throw new OrderRefused(t('la valeur nette de {nav} ne couvre pas la marge initiale de {margin} qu’il demanderait', { nav: formatMoney(nav, 'USD'), margin: formatMoney(margin, 'USD') }));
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

  // An order trades only on a price of its session, as at IBKR: at the market and the stops in the regular hours, a
  // limit before and after them too when it allows it. Out of it, it waits for the next trade in it: a market order
  // sent on a Sunday fills at Monday's open.
  #inSession(order: SimOrder, type: OrderType): boolean {
    const session = this.#market.quote(order.symbol)?.session;
    return session === 'regular' || (order.outsideRth === true && (type === 'LMT' || type === 'STPLMT') && (session === 'pre' || session === 'post'));
  }

  // A stop limit whose stop the price reaches, in its session, becomes its limit and stays so, as at IBKR: past the
  // limit on a gap, it waits there instead of filling at any price.
  #triggered(order: SimOrder, type: OrderType, last: number): OrderType {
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
    if (last === undefined) return;
    for (const order of this.#orders) {
      if (order.symbol !== symbol || !order.trail || this.#orders.some((o) => o !== order && o.bracket !== null && o.bracket === order.bracket && o.role === 'entry')) continue;
      const distance = order.trail.unit === 'amount' ? order.trail.value : (last * order.trail.value) / 100;
      const level = roundToTick(buys(order) ? last + distance : last - distance, MIN_TICK);
      if (buys(order) ? level < order.price : level > order.price) order.price = level;
    }
  }

  // IBKR's fixed pricing on US stocks, as the lab's; in dollars, the account's currency.
  #fill(order: SimOrder, price: number): void {
    const signed = buys(order) ? order.qty : -order.qty;
    const commission = commissionOf(order.qty, price);
    this.#settle(order.symbol, signed, price, 1, commission);
    const n = this.#executions.length + 1;
    this.#executions.push({
      execId: `${order.id}.${n}`,
      permId: n,
      orderRef: this.#refs.get(order.bracket ?? order.id) ?? null,
      symbol: order.symbol,
      currency: 'USD',
      side: order.action,
      qty: order.qty,
      price,
      executedAt: this.#now(),
      fxToBase: 1,
      commission,
    });
  }

  // A fill on the position, the cash and the gains taken.
  #settle(symbol: string, signed: number, price: number, fxToBase: number, commission: number): void {
    const held = this.#positions.get(symbol) ?? { qty: 0, avgCost: 0 };
    const closed = held.qty !== 0 && Math.sign(signed) !== Math.sign(held.qty) ? Math.min(Math.abs(signed), Math.abs(held.qty)) : 0;
    this.#realized += closed * (price - held.avgCost) * Math.sign(held.qty) * fxToBase - commission;
    this.#cash -= signed * price * fxToBase + commission;
    const next = applyFill(held, signed, price);
    if (next.qty === 0) this.#positions.delete(symbol);
    else this.#positions.set(symbol, next);
  }

  // A last price: the orders it reaches fill, the trailing stops follow, the pages get it; the account moves when the
  // stock is held or has an order.
  #priced(quote: Quote): void {
    // Held or ordered before the fills: an order filled to the last share still moves the account.
    const concerned = this.#positions.has(quote.symbol) || this.#orders.some((o) => o.symbol === quote.symbol);
    this.#trail(quote.symbol);
    this.#match(quote.symbol);
    for (const listener of this.#quoteListeners) listener(quote);
    if (concerned) this.#emitAccount();
  }

  // The account from its cash and its positions at their last price (unknown while one has none), its margin under
  // Reg T: the cushion is what is left over the maintenance, in part of the value, as IBKR counts it.
  // ponytail: its day P&L is the desk's own, counted on the value (day-pnl.ts).
  #accountOf(positions: BrokerAccount['positions'], orders: BrokerAccount['orders']): BrokerAccount {
    const fxToBase = { USD: 1 };
    const value = positions.reduce((sum, p) => sum + p.qty * p.marketPrice, 0);
    const nav = this.#cash + value;
    const gross = positions.reduce((sum, p) => sum + Math.abs(p.qty * p.marketPrice), 0);
    const initMargin = INITIAL_MARGIN * gross;
    const maintMargin = positions.reduce((sum, p) => sum + maintenanceOf(p.qty, p.qty * p.marketPrice), 0);
    const availableFunds = nav - initMargin;
    const excessLiquidity = nav - maintMargin;
    const unrealizedPnl = positions.reduce((sum, p) => sum + p.qty * (p.marketPrice - p.avgCost), 0);
    return {
      mode: 'paper',
      simulated: true,
      connected: true,
      baseCurrency: 'USD',
      nav,
      grossPositionValue: gross,
      dayPnl: 0,
      openRiskPct: openRiskPct(positions, activeStops(orders), fxToBase, nav),
      marginCushion: excessLiquidity / nav,
      balances: { cash: this.#cash, buyingPower: Math.max(0, availableFunds) / INITIAL_MARGIN, availableFunds, excessLiquidity, initMargin, maintMargin, unrealizedPnl, realizedPnl: this.#realized, accruedCash: 0 },
      cashByCurrency: [{ currency: 'USD', amount: this.#cash, base: this.#cash }],
      fxToBase,
      positions,
      orders,
      feed: this.#market.state(),
    };
  }

  // Every change of the orders ends here: the book kept when it changed.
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
