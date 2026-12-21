import type { MarketContext } from '../../../shared/market-context.ts';
import type { Plan } from '../../../shared/risk.ts';
import { isCurrency, type Bar, type BrokerAccount, type ChartSession, type Currency, type Instrument, type OrderType, type Period, type Quote, type SymbolMatch, type Tif, type Trail } from '../../../shared/schemas.ts';
import type { WatchItem, Company, ScanCode, ScanMarket, ScanRow } from '../../../shared/schemas.ts';
import type { TradingHours } from './trading-hours.ts';

// outsideRth: eligible outside regular hours at IBKR, on every leg but one at the market.
// tif: the entry's, the day when absent; the stop and the target stay until cancelled. trail: the stop as a trailing
// stop, from its price on.
export type BracketOrder = Plan & { symbol: string; orderType: OrderType; qty: number; ref: string; outsideRth?: boolean; tif?: Tif; trail?: Trail };

// An order alone (`SimpleOrderRequest`), kept until cancelled.
// stop, target: legs attached to it, sent with it and working once it fills, the one cancelling the other.
export type SingleOrder = {
  symbol: string;
  action: 'BUY' | 'SELL';
  orderType: OrderType;
  price: number | null;
  qty: number;
  // A cryptocurrency bought at the market: the amount, in its currency, IBKR fills for.
  cashQty?: number | null;
  ref: string;
  outsideRth?: boolean;
  // A stop limit's limit (orderType STPLMT); price is then the stop.
  limitPrice?: number | null;
  stop?: number | null;
  target?: number | null;
  // Its own: absent, a stop or a limit stays until cancelled, one at the market goes for the day. Its legs stay until
  // cancelled.
  tif?: Tif;
  // A stop (orderType STP) as a trailing stop, from its price on.
  trail?: Trail;
};

// The broker said no, for good: the order is not at the broker, unlike a lost answer whose outcome stays unknown.
export class OrderRefused extends Error {}

// A stop and a target on shares held, the one cancelling the other (OCA), with no entry: added to a position that has
// one exit alone, which they replace. Idempotent on `ref` as a bracket is.
// A stop and a target of one size on shares held, in one OCA group: the one filled takes the other with it.
// stopLimit: the stop leg as a stop limit, at that limit; trail: as a trailing stop, from its price on.
export type ExitPair = { symbol: string; action: 'BUY' | 'SELL'; qty: number; stop: number; target: number; ref: string; outsideRth?: boolean; stopLimit?: number | null; trail?: Trail };

export type PlacedOrder = { brokerOrderId: string };

export type BrokerExecution = {
  execId: string;
  permId: number;
  orderRef: string | null;
  symbol: string;
  currency: Currency;
  side: 'BUY' | 'SELL';
  qty: number;
  price: number;
  executedAt: number;
  // Rate when the fill was read: from here on amounts live in the base currency.
  fxToBase: number;
  // Base currency; null until the broker has reported it.
  commission: number | null;
};

// A fill as a source gives it, kept only whole: a share of a stock, a side, a positive quantity and price, a rate to
// the base currency, a time. Anything else is left out, the same way for the broker's day and the Flex statements.
export function brokerExecution(fields: {
  execId: string | undefined;
  permId: number | undefined;
  orderRef: string | undefined;
  symbol: string | undefined;
  currency: string | undefined;
  side: 'BUY' | 'SELL' | null;
  qty: number;
  price: number;
  executedAt: number | null;
  fxToBase: number;
  commission: number | null;
  stock: boolean;
}): BrokerExecution[] {
  const { execId, permId, orderRef, symbol, currency, side, qty, price, executedAt, fxToBase, commission, stock } = fields;
  if (!stock || !isCurrency(currency) || !side || executedAt === null) return [];
  if (!execId || !symbol || !(qty > 0) || !(price > 0) || !(fxToBase > 0)) return [];
  const kept: BrokerExecution = { execId, permId: permId ?? 0, orderRef: orderRef || null, symbol, currency, side, qty, price, executedAt, fxToBase, commission: commission !== null && Number.isFinite(commission) ? commission : null };
  return [kept];
}

export interface BrokerGateway {
  // Lets go of the broker's connection, when the desk switches account.
  close?(): void;
  instruments(): Instrument[];
  // Stocks whose ticker or name matches, followed or not: those in a currency the desk trades, the others charted only.
  searchSymbols(query: string): Promise<SymbolMatch[]>;
  // Resolves once the contract and its tick rules are known: bars and orders work for it from then on.
  follow(item: WatchItem): Promise<Instrument>;
  unfollow(symbol: string): void;
  account(): BrokerAccount;
  // The session: the regular hours, or with the extended ones; a broker without them gives what it has.
  bars(symbol: string, period: Period, to?: number, session?: ChartSession): Promise<Bar[]>;
  // The stock's market context (shared/market-context.ts), given the company's calendar for the move its options price in
  // through the next report; absent from a broker without one (the Simulation).
  marketContext?(symbol: string, company: Company | null): Promise<MarketContext | null>;
  // The ISIN of a stock whose instrument names none, found elsewhere: the Simulation's (fundamentals/us-isins.ts), null
  // when none is found; absent from a broker whose instruments name theirs (IBKR).
  isinFor?(symbol: string): Promise<string | null>;
  // The S&P 500's daily bars, the market Hermes' calls are scored against; absent from a broker without them.
  benchmarkBars?(): Promise<Bar[]>;
  // The broker's market scanner, asked once: the listings it ranks first on that market, followed or not.
  scan(code: ScanCode, market: ScanMarket): Promise<ScanRow[]>;
  onBar(symbol: string, period: Period, listener: (bar: Bar) => void, session?: ChartSession): () => void;
  // The stock's regular hours, day by day: where its daily bar closes and its last intraday one is cut short. Absent from
  // a broker without them (the Simulation), null until IBKR gives them.
  tradingHours?(symbol: string): TradingHours | null;
  onAccount(listener: (account: BrokerAccount) => void): () => void;
  // Last price and previous close of every followed stock given a live quote, as they change.
  onQuote(listener: (quote: Quote) => void): () => void;
  // The followed stocks given a live quote, the others' quotes stopped: a broker that limits its market data lines
  // (IBKR, about 100 an account) has it; one without a limit quotes every stock it follows.
  quoteOnly?(symbols: ReadonlySet<string>): void;
  // Idempotent on `ref` for the day: a second call with the same ref finds the first order among the open ones, the
  // day's fills or the orders this connection placed, and returns it instead of placing another. An order filled on an
  // earlier day is not seen: the engine resends only an order whose outcome it does not know yet.
  placeBracket(order: BracketOrder): Promise<PlacedOrder>;
  // Idempotent on `ref` as a bracket is.
  placeSingle(order: SingleOrder): Promise<PlacedOrder>;
  placeExitPair(order: ExitPair): Promise<PlacedOrder>;
  // What is at the broker under this ref, as the placements find it; null for none.
  placedUnder(ref: string): Promise<PlacedOrder | null>;
  // The broker's id of the account the desk trades, for what comes from elsewhere to be checked against it (the Flex
  // statements). Never shown nor sent to the browser.
  accountId?(): string;
  // Only for orders this desk placed (`ownedByDesk`); resolve once IBKR has applied the change.
  cancelOrder(id: string): Promise<void>;
  changeOrderPrice(id: string, price: number): Promise<void>;
  changeOrderQty(id: string, qty: number): Promise<void>;
  // The desk's target then its stop on the position cancelled, the position read again, then closed at the market
  // for the shares still held: IBKR counts the working exits with the close as shares to sell, and on a stock it
  // cannot lend refuses the lot as a short sale. Resolves once the close's own fills cover the shares; a refusal
  // (OrderRefused) before the close leaves the position with its stop.
  closePosition(symbol: string): Promise<PlacedOrder>;
  // The day's fills, from every client of the account.
  executions(): Promise<BrokerExecution[]>;
}
