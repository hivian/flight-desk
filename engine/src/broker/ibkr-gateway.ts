import {
  BarSizeSetting,
  ConnectionState,
  IBApiNext,
  MarketDataType,
  OrderAction,
  OrderType as IbkrOrderType,
  SecType,
  TimeInForce,
  WhatToShow,
  isNonFatalError,
  Instrument as ScanInstrument,
  LocationCode,
  ScanCode as IbkrScanCode,
  type Contract,
  type ContractDescription,
  type ContractDetails,
  type OpenOrder,
  type Order,
  type Position,
} from '@stoqey/ib';
import { setTimeout as sleep } from 'node:timers/promises';
import { defer, filter, firstValueFrom, retry, take, timeout, type Observable, type Subscription } from 'rxjs';
import { LEVEL_COPY } from '../../../shared/copy.ts';
import { messageOf } from '../../../shared/errors.ts';
import { brokerFuture, continuousName, futureRoots } from '../../../shared/index-futures.ts';
import { activeStops, tickAt } from '../../../shared/risk.ts';
import { continuousRoot, continuousSymbol, cryptoSymbol, cryptoTicker, CURRENCIES, DEFAULT_CURRENCY, foreignListing, indexSymbol, indexTicker, isCurrency, isCurrencyCode, isIsin, isMetal, listingSymbol, UNKNOWN_BALANCES, type AccountBalances, type Bar, type BrokerAccount, type BrokerNotice, type Currency, type FxRates, type Instrument, type OpenPosition, type OrderType, type Period, type Preset, type Quote, type Quotes, type QuoteSession, type SymbolMatch, type ChartSession, type Trail } from '../../../shared/schemas.ts';
import { sessionAt, sessionHoursOf, type TradingHours } from './trading-hours.ts';
import type { PlanLevel, WatchItem, Company, ScanCode, ScanMarket, ScanRow } from '../../../shared/schemas.ts';
import { type ExitPair, OrderRefused, type BracketOrder, type SingleOrder, type BrokerExecution, type BrokerGateway, type PlacedOrder } from './gateway.ts';
import { foldedPage, foldOf, onFoldedBar, type MarketDay } from './folded-bars.ts';
import { liveWithoutBadPrints, withoutBadPrints } from './bad-prints.ts';
import { CANCELLED_STATUSES, INACTIVE_STATUS,
  LATEST_DURATION,
  PAGE_DURATION,
  describeIbkrFailure,
  ibkrDateTime,
  isEndOfHistory,
  isBefore,
  isDead,
  isStopType,
  openRiskPct,
  rawOrdersOf,
  toBar,
  toExecutions,
  workingOrders,
  type HeldPosition,
  type RawOrder,
  positionsAfter, textOf } from './ibkr-mapping.ts';
import { t } from '../../../shared/text.ts';
import { marketContextOf } from './ibkr-context.ts';
import type { MarketContext } from '../../../shared/market-context.ts';
import { deskDay, zonedParts } from '../../../shared/time.ts';

const CONNECT_TIMEOUT_MS = 15_000;
const QUOTE_PROBE_MS = 5_000;
const ORDER_ACK_TIMEOUT_MS = 10_000;
const ACK_POLL_MS = 250;
const BROKER_ANSWER_MS = 10_000;
const DELAYED_POLL_MS = 20_000;
const ORDERS_POLL_MS = 15_000;
// IBKR may still list an entry it has just filled when its position comes: the orders are read once more after this.
const ORDERS_SETTLE_MS = 2_000;
// The open orders not read again for this long are no picture of the account: the desk counts itself cut off.
const ORDERS_STALE_MS = 60_000;
// The first order id the desk takes. IBKR's request ids (quotes, bars) count up from 1 in the same number space as the
// order ids, and its errors are routed by that number: far apart, neither is taken for the other.
const ORDER_ID_FLOOR = 10_000_000;
// After an error on an order, the time its legs have to show alive anyway before it is taken for a refusal: the error
// may be another request's.
const REFUSAL_SETTLE_MS = 2_000;
// A fill during a cancel reaches the position stream a moment later: the close waits for it before it is sized.
const POSITION_SETTLE_MS = 1_000;
const FILLED_STATUS = 'Filled';
// How long a stop or target must cover more than the position before it is cut down to it: right after a fill the
// orders may come before the position, and a stop cut on that would leave shares unguarded.
const FIT_DELAY_MS = 60_000;
const NOTICES_KEPT = 5;
// An order's reference, cut for a notice.
const REF_SHOWN = 8;
const RECONNECT_MS = 5_000;
const RESUBSCRIBE_MS = 20_000;
const HISTORY_TIMEOUT_MS = 30_000;
const CONTEXT_TIMEOUT_MS = 45_000;
const CONTEXT_TTL_MS = 15 * 60_000;
const SCAN_TIMEOUT_MS = 20_000;
// The rows a scan asks for, of IBKR's 50 at most.
const SCAN_ROWS = 20;
// The markets the desk scans, as IBKR's scanner locates them, each with a floor in its currency that keeps the penny
// stocks out.
const SCAN_LOCATIONS: Record<ScanMarket, { locationCode: LocationCode; abovePrice: number }> = {
  US: { locationCode: LocationCode.STK_US_MAJOR, abovePrice: 5 },
  PARIS: { locationCode: LocationCode.STK_EU_SBF, abovePrice: 1 },
  XETRA: { locationCode: LocationCode.STK_EU_IBIS, abovePrice: 1 },
  HK: { locationCode: LocationCode.STK_HK_SEHK, abovePrice: 1 },
};
const FOLLOW_TIMEOUT_MS = 30_000;
// Stocks tracked at once when the engine starts: each asks its history, IBKR serving 50 such requests at a time, and
// probes a quote line, of about 100 for the account.
const TRACKED_AT_ONCE = 20;
// TWS tick type ids (the typings do not export the enum): real-time ticks, then the delayed ones IBKR sends without a
// market data subscription once the data type is DELAYED.
const LAST_TICKS = [4, 68];
const CLOSE_TICKS = [9, 75];
// The last trade's time, in seconds.
const TIME_TICKS = [45, 88];
// The best bid and ask: a metal at IBKR has no trade, its price is their middle.
const BID_TICKS = [1, 66];
const ASK_TICKS = [2, 67];
// A metal's name as the trader types it, searched as its IBKR code too.
const METAL_NAMES: Record<string, string> = { gold: 'XAU', or: 'XAU', silver: 'XAG', argent: 'XAG', platinum: 'XPT', platine: 'XPT', palladium: 'XPD' };
// IBKR's answer to a security it does not know (an ISIN with no listing).
const NO_SECURITY_CODE = 200;
// With the market shut, a real-time line sends the close but no last price: the last two daily bars stand in for it.
const LAST_SESSIONS = '5 D';
const TAG = { nav: 'NetLiquidation', grossPositionValue: 'GrossPositionValue', cushion: 'Cushion' };
// The other figures of the summary, shown in the Performance page.
const BALANCE_TAG = {
  cash: 'TotalCashValue',
  buyingPower: 'BuyingPower',
  availableFunds: 'AvailableFunds',
  excessLiquidity: 'ExcessLiquidity',
  initMargin: 'InitMarginReq',
  maintMargin: 'MaintMarginReq',
  accruedCash: 'AccruedCash',
} as const;
const ACCOUNT_TAGS = [...Object.values(TAG), ...Object.values(BALANCE_TAG)].join(',');
// The account summary of every account the session manages; the desk reads its own.
const ALL_ACCOUNTS = 'All';
const EXCHANGE_RATE_KEYS = ['$LEDGER-ExchangeRate', 'ExchangeRate'];
// The account values of each currency's cash (the ledger's name is the one the live account sends, 2 Dec. 2026), and
// the entry of their total in the base currency.
const CASH_BALANCE_KEYS = ['$LEDGER-CashBalance', 'CashBalance'];
const BASE_TOTAL = 'BASE';
const SMART_ROUTING = 'SMART';
// The Hong Kong dollar's peg to the US dollar: the middle of its band.
const HKD_PER_USD = 7.8;
// London quotes its stocks in pence: IBKR names their contract in pounds with this price magnifier, and gives their
// quotes, bars, ticks, orders and fills in pence, their average cost and value in pounds.
const PENCE = 100;
// A rate the ledger lacks (a currency the account never held) is asked of IBKR's forex venue, again after an hour.
const FX_VENUE = 'IDEALPRO';
const ASKED_RATE_MS = 60 * 60_000;
// IBKR's own listings of a stock that do not trade: a corporate action's (an exchange offer, a conversion), a valuation.
const NOT_TRADED = new Set(['CORPACT', 'VALUE']);
// IBKR answers one search of symbols a second: the second one waits.
const SEARCH_PACING_MS = 1_100;
// "XIAOMI CORP-CLASS B" → "XIAOMI CORP": the company, whatever the share class.
const companyOf = (description: string) => description.split('-')[0]!.trim();
const FALLBACK_TICK = 0.01;
const DATES_AS_EPOCH = 2;
const REGULAR_HOURS_ONLY = 1;
const ALL_HOURS = 0;
// IBKR lists each future on its algo venue as well as on its exchange: the exchange's line is the one kept.
const ALGO_VENUE = 'QBALGO';
const PAPER_ACCOUNT_PREFIX = 'D';
// IBKR reports these codes through the error channel although the order went through, as it does its notices of the
// 2100s (data farm connections and the like).
const WARNING_CODES = new Set([399, 2109]);
const isWarning = (code: number, error: Error) => WARNING_CODES.has(code) || isNonFatalError(code, error);

const NO_ANSWER = 'IBKR does not answer: the gateway lost its connection to the servers.';
const NOT_CONFIRMED = 'no confirmation from the broker in time';
const SCAN_REFUSED = 'IBKR refuses this scan ({reason}): its scanner needs a market data subscription for that exchange.';
const NO_NOTICES: ReadonlySet<number> = new Set();
// IBKR confirms a cancellation through its error channel ("Order Canceled").
const CANCEL_NOTICES: ReadonlySet<number> = new Set([202]);
const PRICE_TOLERANCE = 1e-9;

// A gateway cut off from the IBKR servers keeps the API socket open and never answers. ponytail: the request itself is
// not cancelled (IBApiNext keeps it until an answer); the gateway sends none while disconnected (#within), so they do
// not pile up over a long cut-off.
const within = <T>(request: Promise<T>, ms: number): Promise<T> =>
  Promise.race([
    request,
    sleep(ms, undefined, { ref: false }).then((): never => {
      throw new Error(NO_ANSWER);
    }),
  ]);

// IBApiNext ends a stream at its first IBKR error ("Duplicate ticker id" when the gateway restarts, for one) and drops it
// from its registry, so ask the API for a fresh stream. The pause keeps a refused bar stream within IBKR's pacing limits.
const resilient = <T>(open: () => Observable<T>): Observable<T> => defer(open).pipe(retry({ delay: RESUBSCRIBE_MS }));

// IBKR has no quarter, half-year, year nor fortnight, nor the trader's own intervals: made of shorter ones (`folded-bars.ts`).
const BAR_SIZE = {
  '1m': BarSizeSetting.MINUTES_ONE,
  '2m': BarSizeSetting.MINUTES_TWO,
  '3m': BarSizeSetting.MINUTES_THREE,
  '5m': BarSizeSetting.MINUTES_FIVE,
  '10m': BarSizeSetting.MINUTES_TEN,
  '15m': BarSizeSetting.MINUTES_FIFTEEN,
  '30m': BarSizeSetting.MINUTES_THIRTY,
  '1h': BarSizeSetting.HOURS_ONE,
  '2h': BarSizeSetting.HOURS_TWO,
  '3h': BarSizeSetting.HOURS_THREE,
  '4h': BarSizeSetting.HOURS_FOUR,
  '1D': BarSizeSetting.DAYS_ONE,
  '1W': BarSizeSetting.WEEKS_ONE,
  '1M': BarSizeSetting.MONTHS_ONE,
} satisfies Partial<Record<Preset, BarSizeSetting>>;
const isServed = (period: Period): period is keyof typeof BAR_SIZE => period in BAR_SIZE;

const ENTRY_TYPE: Record<OrderType, IbkrOrderType> = {
  LMT: IbkrOrderType.LMT,
  STP: IbkrOrderType.STP,
  MKT: IbkrOrderType.MKT,
  STPLMT: IbkrOrderType.STP_LMT,
};

// A stop at its price, or trailing from it (IBKR's TRAIL: its first level in trailStopPrice, the distance in auxPrice or
// trailingPercent).
const stopFields = (price: number, trail?: Trail): Pick<Order, 'orderType' | 'auxPrice' | 'trailStopPrice' | 'trailingPercent'> =>
  trail ? { orderType: IbkrOrderType.TRAIL, trailStopPrice: price, ...(trail.unit === 'amount' ? { auxPrice: trail.value } : { trailingPercent: trail.value }) } : { orderType: IbkrOrderType.STP, auxPrice: price };
// An order of the desk no longer listed at IBKR: told by its type.
class OrderGone extends Error {}

const isStopOrder = (o: OpenOrder) => isStopType(String(o.order.orderType));

// contract: the bars' and the orders'; quoteContract: the quotes'. They differ for a continuous future, whose chain has
// bars but no quotes: those come from the month it stands for now.
// `hours`: the regular session day by day, for the session of each trade.
type Tracked = { instrument: Instrument; contract: Contract; quoteContract: Contract; hours: TradingHours | null };
const hoursOf = (detail: ContractDetails) => sessionHoursOf(detail);
// The balances are always carried here: unknown until IBKR sends them, never absent.
type Summary = Omit<BrokerAccount, 'openRiskPct' | 'positions' | 'orders' | 'balances'> & { balances: AccountBalances };

const isStock = (contract: Contract) => contract.secType === SecType.STK;
const isIndex = (contract: Contract) => contract.secType === SecType.IND;
const isCrypto = (contract: Contract) => contract.secType === SecType.CRYPTO;
// The day the trader's own intervals are counted on; without the contract's hours, UTC's.
const marketDayOf = (tracked: Tracked | undefined): MarketDay | undefined => {
  const day = tracked?.hours && [...tracked.hours.days.values()].find((each) => each !== null);
  if (!tracked || !day) return tracked && isCrypto(tracked.contract) ? { zone: 'UTC', open: 0, weekends: true } : undefined;
  const { hour, minute } = zonedParts(day.start, tracked.hours!.zone);
  return { zone: tracked.hours!.zone, open: hour * 60 + minute, weekends: isCrypto(tracked.contract) };
};
const isCommodity = (contract: Contract) => contract.secType === SecType.CMDTY;
// What IBKR's bars carry: a metal has no trade, its bars are of the middle of bid and ask; a cryptocurrency's are its
// aggregated trades at Zero Hash's European venue. IBKR names the right one when asked another ("Expected what to show
// is TRADES"): learned for the contract, and asked again with it.
const whatToShowOf = (contract: Contract) => (isCommodity(contract) ? WhatToShow.MIDPOINT : isCrypto(contract) ? WhatToShow.AGGTRADES : WhatToShow.TRADES);
const EXPECTED_WHAT = /Expected what to show is (\w+)/;
const learnedWhat = new Map<number, WhatToShow>();
const whatFor = (contract: Contract) => (contract.conId !== undefined ? learnedWhat.get(contract.conId) : undefined) ?? whatToShowOf(contract);
// The same history asked again before IBKR answered (a quarter's chart and its live bar, a page reloaded) shares the
// first request: IBKR serves an account's history requests one after another, a slow stock's (NOV at Xetra, seconds
// each) piling up behind each other, and one given up after its timeout still answered.
const pendingHistory = new WeakMap<IBApiNext, Map<string, ReturnType<typeof askHistory>>>();
// The bars a live crypto bar is read against: enough for the usual range around it.
const LIVE_CONTEXT = 40;
function historicalData(ib: IBApiNext, contract: Contract, end: string | undefined, duration: string, size: BarSizeSetting, useRth: number) {
  const key = [contract.conId ?? contract.symbol, contract.exchange, end, duration, size, useRth].join('|');
  const pending = pendingHistory.get(ib) ?? new Map<string, ReturnType<typeof askHistory>>();
  pendingHistory.set(ib, pending);
  const asked = pending.get(key) ?? askHistory(ib, contract, end, duration, size, useRth).finally(() => pending.delete(key));
  pending.set(key, asked);
  return asked;
}
async function askHistory(ib: IBApiNext, contract: Contract, end: string | undefined, duration: string, size: BarSizeSetting, useRth: number) {
  const what = whatFor(contract);
  try {
    return await ib.getHistoricalData(contract, end, duration, size, what, useRth, DATES_AS_EPOCH);
  } catch (failure) {
    const expected = EXPECTED_WHAT.exec(textOf(failure))?.[1] as WhatToShow | undefined;
    if (!expected || expected === what || contract.conId === undefined) throw failure;
    learnedWhat.set(contract.conId, expected);
    return ib.getHistoricalData(contract, end, duration, size, expected, useRth, DATES_AS_EPOCH);
  }
}
// A future's standard contract on each exchange that lists it (FDAX, not its mini nor its micro): the most traded,
// with the largest multiplier. IBKR's algo venue is left out.
function standardContracts(details: readonly ContractDetails[]): ContractDetails[] {
  const kept = new Map<string, ContractDetails>();
  for (const detail of details) {
    const { exchange, multiplier = 0 } = detail.contract;
    if (!exchange || exchange === ALGO_VENUE) continue;
    const best = kept.get(exchange);
    if (!best || multiplier > (best.contract.multiplier ?? 0)) kept.set(exchange, detail);
  }
  return [...kept.values()];
}

// A continuous future, a cryptocurrency and a metal trade round the clock or nearly: their bars are all hours, whatever
// the chart asks.
const sessionOf = (contract: Contract, session: ChartSession = 'regular') =>
  contract.secType === SecType.CONTFUT || isCrypto(contract) || isCommodity(contract) || session === 'extended' ? ALL_HOURS : REGULAR_HOURS_ONLY;

async function probeQuotes(ib: IBApiNext, contract: Contract): Promise<Quotes> {
  ib.setMarketDataType(MarketDataType.REALTIME);
  return firstValueFrom(ib.getMarketData(contract, '', false, false).pipe(take(1), timeout(QUOTE_PROBE_MS)))
    .then((): Quotes => 'realtime')
    .catch((): Quotes => 'delayed');
}

// The increments of a price rule, asked once a connection: the lists' stocks share a handful of rules, and the library
// spaces its requests (40 a second).
const marketRules = new WeakMap<IBApiNext, Map<string, ReturnType<IBApiNext['getMarketRule']>>>();
function marketRule(ib: IBApiNext, id: string) {
  const known = marketRules.get(ib) ?? new Map<string, ReturnType<IBApiNext['getMarketRule']>>();
  marketRules.set(ib, known);
  const rule = known.get(id) ?? ib.getMarketRule(Number(id));
  known.set(id, rule);
  rule.catch(() => known.delete(id));
  return rule;
}

async function track(ib: IBApiNext, query: Contract): Promise<Tracked> {
  const root = query.symbol ? continuousRoot(query.symbol) : null;
  const index = query.symbol ? indexTicker(query.symbol) : null;
  const crypto = query.symbol ? cryptoTicker(query.symbol) : null;
  const metal = query.symbol && isMetal(query.symbol) ? query.symbol : null;
  // A stock in another currency (1810.HKD): its own ticker and currency at IBKR.
  const foreign = query.symbol ? foreignListing(query.symbol) : null;
  const details = await ib.getContractDetails(
    foreign ? { secType: SecType.STK, exchange: SMART_ROUTING, ...query, symbol: foreign.ticker, currency: foreign.currency } :
    root
      ? { ...brokerFuture(root), secType: SecType.CONTFUT, exchange: query.primaryExch, currency: query.currency }
      : index
        ? { symbol: index, secType: SecType.IND, exchange: query.primaryExch, currency: query.currency }
        : crypto
          ? { symbol: crypto, secType: SecType.CRYPTO, currency: query.currency }
          : metal
            ? { symbol: metal, secType: SecType.CMDTY, exchange: SMART_ROUTING, currency: query.currency }
            : { secType: SecType.STK, exchange: SMART_ROUTING, ...query },
  );
  // A cryptocurrency on the venue the list names (ZEROHASHE, Zero Hash's European one, for an account in Europe), else
  // the first IBKR gives.
  const [detail] = root ? standardContracts(details) : crypto ? [details.find((d) => d.contract.exchange === query.primaryExch) ?? details[0]] : details;
  const found = detail?.contract;
  if (!detail || !found?.conId || !found.symbol || !found.currency || (!foreign && !isCurrency(found.currency))) {
    throw new Error(t('Contract not found, or in a currency the desk does not trade: {name}', { name: String(query.symbol ?? query.conId) }));
  }
  const exchange = (root || index || crypto ? found.exchange : metal ? SMART_ROUTING : found.primaryExch) ?? query.primaryExch ?? SMART_ROUTING;
  const routed = detail.validExchanges?.split(',').includes(SMART_ROUTING) ?? true;
  // The shares it trades by, when more than one: Hong Kong's board lots (sizeIncrement, 200 for Xiaomi).
  const lot = Number(detail.sizeIncrement ?? detail.minSize ?? 1);
  const contract: Contract = root
    ? { symbol: found.symbol, secType: SecType.CONTFUT, exchange, currency: found.currency, tradingClass: found.tradingClass, multiplier: found.multiplier }
    : index
      ? { conId: found.conId, symbol: found.symbol, secType: SecType.IND, exchange, currency: found.currency }
      : crypto || metal
        ? { conId: found.conId, symbol: found.symbol, secType: crypto ? SecType.CRYPTO : SecType.CMDTY, exchange, currency: found.currency }
        : // Routed by IBKR where it can be; a stock it does not route (Hong Kong's) at its own exchange, its history and
          // its orders there.
          { conId: found.conId, symbol: found.symbol, secType: SecType.STK, exchange: routed ? SMART_ROUTING : (found.primaryExch ?? SMART_ROUTING), currency: found.currency, primaryExch: found.primaryExch };
  const quoteContract: Contract = root ? { conId: found.conId, exchange } : contract;
  const exchanges = detail.validExchanges?.split(',') ?? [];
  const rules = detail.marketRuleIds?.split(',') ?? [];
  const ruleId = rules[exchanges.indexOf(exchange)] ?? rules[0];
  const tickBands = ruleId ? await marketRule(ib, ruleId) : [];
  // A London stock quoted in pence is priced in GBX throughout the desk: its sizing and its P&L at a hundredth of a pound.
  const currency = isStock(contract) && found.currency === 'GBP' && detail.priceMagnifier === PENCE ? 'GBX' : found.currency;
  const lastClose = await historicalData(ib, contract, undefined, LATEST_DURATION['1D'], BAR_SIZE['1D'], sessionOf(contract))
    .then((bars) => bars.at(-1)?.close)
    .catch(() => undefined);
  return {
    contract,
    quoteContract,
    hours: hoursOf(detail),
    instrument: {
      symbol: root ? continuousSymbol(root) : index ? indexSymbol(found.symbol) : crypto ? cryptoSymbol(found.symbol) : metal ? found.symbol : listingSymbol(found.symbol, found.currency),
      name: root ? continuousName(root, detail.longName ?? found.symbol) : `${(detail.longName ?? found.symbol).trim()}${index ? ' (index)' : ''}`,
      currency,
      // A cryptocurrency or a metal keeps the venue its list names: the same stock, added again, is no other listing.
      exchange: crypto || metal ? (query.primaryExch ?? exchange) : exchange,
      isin: detail.secIdList?.find((id) => id.tag === 'ISIN')?.value ?? null,
      minTick: (lastClose !== undefined ? tickAt(tickBands, lastClose) : null) ?? detail.minTick ?? FALLBACK_TICK,
      tickBands,
      quotes: await probeQuotes(ib, quoteContract),
      ...(isStock(contract) && Number.isInteger(lot) && lot > 1 ? { lotSize: lot } : {}),
    },
  };
}

// `run` on every item, `size` of them at a time, the results in the items' order.
async function inTurn<T, R>(items: readonly T[], size: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  const worker = async () => {
    for (let i = next++; i < items.length; i = next++) results[i] = await run(items[i]!);
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
  return results;
}

// A stock listed on SMART (added from the Simulation on real prices, whose data names no exchange): found by its symbol
// and currency alone, IBKR knowing no primary exchange of that name.
const contractOf = (item: WatchItem): Contract => ({ symbol: item.symbol, currency: item.currency, ...(item.primaryExchange === SMART_ROUTING ? {} : { primaryExch: item.primaryExchange }) });
// A contract as the desk names its stock (VOD.GBP), followed or not.
const deskSymbol = ({ symbol, currency }: Pick<Contract, 'symbol' | 'currency'>) => (symbol && currency ? listingSymbol(symbol, currency) : symbol);
// An amount per share IBKR gives in pounds (a position's cost, its value), in pence for a stock quoted in them.
const inUnit = (value: number, currency: string) => (currency === 'GBX' ? value * PENCE : value);

// failFast: a gateway logged in by hand (the live one) that closes the socket has nobody logged in, and that answer is
// final; one that logs itself in (paper) may still be starting, and the connection is tried again until the timeout.
// api: the IB API itself, given by the tests (a fake that answers as IB Gateway does); a real connection otherwise.
// quoted: the stocks given a live quote from the start (`quoteOnly`); every one followed when not given.
type ConnectOptions = { host: string; port: number; clientId: number; watchlist: readonly WatchItem[]; quoted?: ReadonlySet<string>; failFast?: boolean; signal?: AbortSignal; api?: IBApiNext };

export class IbkrGateway implements BrokerGateway {
  #ib: IBApiNext;
  #accountId: string;
  #clientId: number;
  #tracked: Map<string, Tracked>;
  #tracking = new Set<number>();
  #listeners = new Set<(account: BrokerAccount) => void>();
  #positions: Position[] = [];
  // No answer yet is not "no position": until IBKR has listed them, after each reconnection too, the open risk is unknown.
  #positionsKnown = false;
  #marketPrices = new Map<number, number>();
  #priceFeeds = new Map<number, Subscription>();
  #openOrders: OpenOrder[] = [];
  #summary: Summary;
  #ordersPoll: NodeJS.Timeout | undefined;
  #placing: Promise<unknown> = Promise.resolve();
  #placed = new Map<string, PlacedOrder>();
  // When the open orders were last read; what IBKR did on its own to the desk's orders; the ids the desk cancelled
  // itself, its brackets' legs with them; when each stop or target was first seen covering more than the position.
  #ordersAt = 0;
  #notices: BrokerNotice[] = [];
  #noticed = new Set<string>();
  // The base currency once IBKR has said it, the rates its ledger gives, and those asked of its forex venue by pair.
  #baseKnown = false;
  #ledgerRates: FxRates = {};
  #askedRates = new Map<string, { at: number; rate: number }>();
  // Each stock's market context, kept CONTEXT_TTL_MS: five requests to the broker each time.
  #contexts = new Map<string, { at: number; value: Promise<MarketContext | null> }>();
  #cancelling = new Set<number>();
  #overSince = new Map<number, number>();
  #lastOrderId = 0;
  #quoteFeeds = new Map<string, Subscription>();
  // The followed stocks given a quote line; null, every one.
  #quoted: ReadonlySet<string> | null;
  // Each quoted stock's previous close: IBKR sends it once, the trades after it.
  #closes = new Map<string, number>();
  #refreshingHours = new Set<string>();
  #quoteListeners = new Set<(quote: Quote) => void>();
  // The account's streams, ended on close: a gateway closed by a switch or a logout leaves nothing behind.
  #feeds: Subscription[] = [];
  // Stocks priced from their daily bars since their line gave no last price; asked once, until a live price comes.
  #pricedFromBars = new Set<string>();

  private constructor(ib: IBApiNext, accountId: string, clientId: number, tracked: Tracked[], quoted: ReadonlySet<string> | null) {
    this.#ib = ib;
    this.#quoted = quoted;
    this.#accountId = accountId;
    this.#clientId = clientId;
    this.#tracked = new Map(tracked.map((t) => [t.instrument.symbol, t]));
    this.#summary = {
      mode: accountId.startsWith(PAPER_ACCOUNT_PREFIX) ? 'paper' : 'live',
      connected: true,
      baseCurrency: DEFAULT_CURRENCY,
      nav: Number.NaN,
      grossPositionValue: Number.NaN,
      dayPnl: Number.NaN,
      marginCushion: Number.NaN,
      balances: UNKNOWN_BALANCES,
      fxToBase: {},
    };
  }

  // Given up (`signal`), the connection closes at once, its client id free for the next one: the stocks it still asks for
  // would hold it for minutes.
  static async connect(options: ConnectOptions): Promise<IbkrGateway> {
    const { host, port, signal } = options;
    signal?.throwIfAborted();
    const ib = options.api ?? new IBApiNext({ host, port, reconnectInterval: RECONNECT_MS });
    const givenUp = new Promise<never>((_, reject) =>
      signal?.addEventListener('abort', () => {
        ib.disconnect();
        reject(signal.reason);
      }),
    );
    return Promise.race([IbkrGateway.#open(ib, options), givenUp]);
  }

  static async #open(ib: IBApiNext, { host, port, clientId, watchlist, quoted, failFast = false, signal }: ConnectOptions): Promise<IbkrGateway> {
    ib.connect(clientId);
    let attempted = false;
    const settled = ib.connectionState.pipe(
      filter((state) => {
        if (state === ConnectionState.Connecting) attempted = true;
        return state === ConnectionState.Connected || (failFast && attempted && state === ConnectionState.Disconnected);
      }),
      timeout(CONNECT_TIMEOUT_MS),
    );
    if ((await firstValueFrom(settled).catch(() => null)) !== ConnectionState.Connected) {
      ib.disconnect();
      throw new Error(t('IB Gateway unreachable on {host}:{port}. It may still be starting: try again in a minute.', { host, port: String(port) }));
    }
    // Connected, a failure from here on closes the connection: left open, it would reconnect on its own with the same
    // client id and take it from the next attempt.
    let gateway: IbkrGateway | undefined;
    try {
      const accounts = await within(ib.getManagedAccounts(), BROKER_ANSWER_MS);
      const [accountId] = accounts;
      if (!accountId) throw new Error('No IBKR account on this session.');
      // Its orders would go to IBKR's default account, and another account's stops would seem to guard this one's shares.
      if (accounts.length > 1) {
        throw new Error(t('This IBKR session manages {count} accounts, and the desk trades only one: log in with a username that manages that one alone.', { count: accounts.length }));
      }
      // TRACKED_AT_ONCE at a time: each one waits up to QUOTE_PROBE_MS for a live quote, which never comes while IBKR
      // refuses the data.
      // ponytail: a stock IBKR no longer knows is left out silently; it drops from the list the trader sees.
      const found = await inTurn(watchlist, TRACKED_AT_ONCE, async (item) => (signal?.aborted ? null : within(track(ib, contractOf(item)), FOLLOW_TIMEOUT_MS).catch(() => null)));
      signal?.throwIfAborted();
      const tracked = found.filter((t) => t !== null);
      gateway = new IbkrGateway(ib, accountId, clientId, tracked, quoted ?? null);
      await gateway.#followAccount();
      signal?.throwIfAborted();
      for (const t of tracked) gateway.#followQuote(t);
      return gateway;
    } catch (failure) {
      if (gateway) gateway.close();
      else ib.disconnect();
      throw failure;
    }
  }

  close(): void {
    clearInterval(this.#ordersPoll);
    for (const feed of [...this.#feeds, ...this.#quoteFeeds.values(), ...this.#priceFeeds.values()]) feed.unsubscribe();
    this.#feeds = [];
    this.#quoteFeeds.clear();
    this.#priceFeeds.clear();
    this.#ib.disconnect();
    // Its connection feed is gone with the others: it says itself that it is cut off, for the desk to show it.
    this.#positionsKnown = false;
    this.#summary = { ...this.#summary, connected: false };
    this.#emit();
  }

  // A request sent while the gateway is away would wait for its return and pile up with the next ones: refused at once.
  #whileConnected<T>(request: () => Promise<T>, ms: number): Promise<T> {
    return this.#summary.connected ? within(request(), ms) : Promise.reject(new Error(NO_ANSWER));
  }

  instruments(): Instrument[] {
    return [...this.#tracked.values()].map((t) => t.instrument);
  }

  async searchSymbols(query: string): Promise<SymbolMatch[]> {
    if (isIsin(query.trim().toUpperCase())) return this.#byIsin(query.trim().toUpperCase());
    const metalCode = METAL_NAMES[query.trim().toLowerCase()];
    const [continuous, matched] = await Promise.all([
      Promise.all(futureRoots(query).map((root) => this.#continuousFutures(root))).then((lists) => lists.flat()),
      Promise.all([query, ...(metalCode ? [metalCode] : [])].map((q) => this.#whileConnected(() => this.#ib.getMatchingSymbols(q), BROKER_ANSWER_MS))).then((lists) => lists.flat()),
    ]);
    const found = [...matched, ...(await this.#listedElsewhere(matched))];
    // A stock in a currency the desk does not trade, charted only under its currency (D05.SGD): once per company, at the
    // listing IBKR gives first, its home market's.
    const companies = new Set<string>();
    const stocks = found.flatMap(({ contract }) => {
      const { symbol, currency, primaryExch, description } = contract ?? {};
      if (!contract || !isStock(contract) || !symbol || !currency || !primaryExch || NOT_TRADED.has(primaryExch)) return [];
      const listing = { symbol: listingSymbol(symbol, currency), name: description ?? symbol, currency, exchange: primaryExch };
      // A ticker its currency's suffix would not read back (a slash, a lowercase letter): the desk could not follow it.
      if (listing.symbol !== symbol && !foreignListing(listing.symbol)) return [];
      if (isCurrency(currency)) return [listing];
      const company = companyOf(description ?? symbol);
      if (companies.has(company)) return [];
      companies.add(company);
      return [listing];
    });
    // A cash index comes with its exchange as a stock's primary one (CBOE for SPX, NASDAQ for NDX, EUREX for DAX), or in
    // the exchange field; charted only, as a continuous future.
    const indices = found.flatMap(({ contract }) => {
      const { symbol, currency, primaryExch, exchange, description } = contract ?? {};
      const venue = primaryExch || exchange;
      if (!contract || !isIndex(contract) || !symbol || !venue || !isCurrency(currency)) return [];
      return [{ symbol: indexSymbol(symbol), name: `${description ?? symbol} (index)`, currency, exchange: venue }];
    });
    // A cryptocurrency and a precious metal, charted only, at the venue IBKR names for them.
    const others = found.flatMap(({ contract }) => {
      const { symbol, currency, primaryExch, exchange, description } = contract ?? {};
      const venue = primaryExch || exchange;
      if (!contract || !symbol || !venue || !isCurrency(currency)) return [];
      if (isCrypto(contract)) return [{ symbol: cryptoSymbol(symbol), name: description ?? symbol, currency, exchange: venue }];
      return isCommodity(contract) && isMetal(symbol) ? [{ symbol, name: description ?? symbol, currency, exchange: venue }] : [];
    });
    const all = [...continuous, ...indices, ...others, ...stocks];
    return all.filter((match, i) => all.findIndex((m) => m.symbol === match.symbol && m.exchange === match.exchange) === i);
  }

  // A search that finds stocks in currencies the desk does not trade only (D05, DBS in Singapore dollars): the first
  // company's listings in the ones it trades too, an ADR among them, searched by its name. Once, IBKR answering one
  // search a second.
  async #listedElsewhere(found: readonly ContractDescription[]): Promise<ContractDescription[]> {
    if (found.some(({ contract }) => contract && isStock(contract) && isCurrency(contract.currency))) return [];
    const foreign = found.find(({ contract }) => contract && isStock(contract) && contract.description)?.contract;
    if (!foreign) return [];
    const company = companyOf(foreign.description!);
    await sleep(SEARCH_PACING_MS);
    return this.#whileConnected(() => this.#ib.getMatchingSymbols(company), BROKER_ANSWER_MS).catch(() => []);
  }

  // The stock an ISIN names, once per listing in a currency the desk trades under its primary exchange (IBKR lists every
  // venue of each). An ISIN IBKR does not know is no failure: nothing found.
  async #byIsin(isin: string): Promise<SymbolMatch[]> {
    const details = await this.#whileConnected(() => this.#ib.getContractDetails({ secIdType: 'ISIN', secId: isin, secType: SecType.STK }), BROKER_ANSWER_MS).catch(
      (failure: unknown) => {
        if ((failure as { code?: unknown } | null)?.code === NO_SECURITY_CODE) return [];
        throw describeIbkrFailure(failure);
      },
    );
    const listings = new Map<string, SymbolMatch>();
    for (const { contract, longName } of details) {
      const { symbol, currency, primaryExch } = contract;
      if (!symbol || !primaryExch || !isCurrency(currency)) continue;
      const key = `${symbol}|${primaryExch}|${currency}`;
      if (!listings.has(key)) listings.set(key, { symbol: listingSymbol(symbol, currency), name: longName ?? symbol, currency, exchange: primaryExch });
    }
    return [...listings.values()];
  }

  // The continuous future on this root, once per exchange that lists it; none when IBKR knows no such future.
  async #continuousFutures(root: string): Promise<SymbolMatch[]> {
    const details = await this.#whileConnected(() => this.#ib.getContractDetails({ ...brokerFuture(root), secType: SecType.CONTFUT }), BROKER_ANSWER_MS).catch(() => []);
    return standardContracts(details).flatMap(({ contract, longName }) => {
      const { symbol, exchange, currency } = contract;
      if (!symbol || !exchange || !isCurrency(currency)) return [];
      return [{ symbol: continuousSymbol(root), name: continuousName(root, longName ?? symbol), currency, exchange }];
    });
  }

  async follow(item: WatchItem): Promise<Instrument> {
    const tracked = await this.#whileConnected(() => track(this.#ib, contractOf(item)), FOLLOW_TIMEOUT_MS);
    this.#tracked.set(tracked.instrument.symbol, tracked);
    this.#followQuote(tracked);
    this.#emit();
    return tracked.instrument;
  }

  unfollow(symbol: string): void {
    this.#tracked.delete(symbol);
    this.#stopQuote(symbol);
    this.#emit();
  }

  quoteOnly(symbols: ReadonlySet<string>): void {
    this.#quoted = symbols;
    // A copy of the keys: stopping a quote takes it out of the map walked.
    for (const symbol of Array.from(this.#quoteFeeds.keys())) if (!symbols.has(symbol)) this.#stopQuote(symbol);
    for (const tracked of this.#tracked.values()) this.#followQuote(tracked);
  }

  #stopQuote(symbol: string): void {
    this.#quoteFeeds.get(symbol)?.unsubscribe();
    this.#quoteFeeds.delete(symbol);
    this.#closes.delete(symbol);
    this.#pricedFromBars.delete(symbol);
  }

  onQuote(listener: (quote: Quote) => void): () => void {
    this.#quoteListeners.add(listener);
    return () => this.#quoteListeners.delete(listener);
  }

  // One market data line per quoted stock, SMART's: since US stocks trade 23 hours (6 Dec. 2026), the night's trades
  // come on it too (IBKR's OVERNIGHT venue lists them no more), told apart by their time.
  #followQuote(tracked: Tracked): void {
    const { symbol } = tracked.instrument;
    if (this.#quoteFeeds.has(symbol) || (this.#quoted && !this.#quoted.has(symbol))) return;
    this.#quoteFeeds.set(symbol, this.#quoteLine(tracked));
  }

  // DELAYED gives real-time prices where the account subscribes, delayed ones elsewhere; it is set before each request
  // since the quote probe switches the connection to REALTIME.
  #quoteLine(tracked: Tracked): Subscription {
    const { symbol } = tracked.instrument;
    return resilient(() => {
      this.#ib.setMarketDataType(MarketDataType.DELAYED);
      return this.#ib.getMarketData(tracked.quoteContract, '', false, false);
    }).subscribe(({ all }) => {
      const value = (ticks: number[]) => ticks.map((tick) => all.get(tick)?.value).find((v) => v !== undefined && v > 0);
      const bid = value(BID_TICKS);
      const ask = value(ASK_TICKS);
      const last = value(LAST_TICKS) ?? (isCommodity(tracked.contract) && bid !== undefined && ask !== undefined ? (bid + ask) / 2 : undefined);
      if (last === undefined) return void this.#priceFromBars(symbol, tracked.contract);
      // A trade without its time (a first snapshot) is not placed outside the session: it may be the last close.
      const stamp = value(TIME_TICKS);
      const session = stamp === undefined ? 'regular' : this.#sessionOf(tracked, stamp * 1000);
      const close = value(CLOSE_TICKS);
      if (close !== undefined) this.#closes.set(symbol, close);
      this.#pricedFromBars.delete(symbol);
      this.#publish({ symbol, last, previousClose: this.#closes.get(symbol) ?? null, session });
    });
  }

  // The session of a trade by the contract's regular hours; a day past the hours IBKR gave asks for them again, the
  // trade counted in the session meanwhile.
  #sessionOf(tracked: Tracked, at: number): QuoteSession {
    const session = tracked.hours ? sessionAt(tracked.hours, at) : 'regular';
    if (session !== null) return session;
    void this.#refreshHours(tracked);
    return 'regular';
  }

  async #refreshHours(tracked: Tracked): Promise<void> {
    const { symbol } = tracked.instrument;
    if (this.#refreshingHours.has(symbol)) return;
    this.#refreshingHours.add(symbol);
    try {
      const [detail] = await this.#whileConnected(() => this.#ib.getContractDetails(tracked.quoteContract), BROKER_ANSWER_MS);
      if (detail) tracked.hours = hoursOf(detail);
    } catch {
      // Asked again at the next trade.
    } finally {
      this.#refreshingHours.delete(symbol);
    }
  }

  #publish(quote: Quote): void {
    for (const listener of this.#quoteListeners) listener(quote);
  }

  async #priceFromBars(symbol: string, contract: Contract): Promise<void> {
    if (this.#pricedFromBars.has(symbol)) return;
    this.#pricedFromBars.add(symbol);
    const raw = await this.#whileConnected(
      () => historicalData(this.#ib, contract, undefined, LAST_SESSIONS, BarSizeSetting.DAYS_ONE, sessionOf(contract)),
      HISTORY_TIMEOUT_MS,
    ).catch(() => []);
    const [before, last] = raw.flatMap((entry) => toBar(entry) ?? []).slice(-2);
    // A live price may have come meanwhile: it wins.
    if (last && this.#pricedFromBars.has(symbol)) this.#publish({ symbol, last: last.close, previousClose: before?.close ?? null, session: 'regular' });
    // No bars (refused, gateway cut off): asked again at a later tick, not at every one.
    else if (!last) setTimeout(() => this.#pricedFromBars.delete(symbol), RESUBSCRIBE_MS).unref();
  }

  account(): BrokerAccount {
    const held = this.#heldPositions();
    const orders = workingOrders(this.#rawOrders(), held, this.#clientId);
    return {
      ...this.#summary,
      // The orders not read for a minute: no figure of the account can be trusted, nothing leaves on it.
      connected: this.#summary.connected && Date.now() - this.#ordersAt <= ORDERS_STALE_MS,
      fxToBase: { ...this.#summary.fxToBase },
      openRiskPct: this.#positionsKnown ? openRiskPct(held, activeStops(orders), this.#summary.fxToBase, this.#summary.nav) : Number.NaN,
      positions: this.#openPositions(),
      positionsKnown: this.#positionsKnown,
      orders,
      notices: [...this.#notices],
    };
  }

  marketContext(symbol: string, company: Company | null): Promise<MarketContext | null> {
    const tracked = this.#tracked.get(symbol);
    if (!tracked || !isStock(tracked.contract)) return Promise.resolve(null);
    const now = Date.now();
    const kept = this.#contexts.get(symbol);
    if (kept && now - kept.at < CONTEXT_TTL_MS) return kept.value;
    const value = this.#whileConnected(
      () => marketContextOf({ ib: this.#ib, contract: tracked.contract, symbol, dailyBars: () => this.bars(symbol, '1D'), company, today: deskDay(now), now }),
      CONTEXT_TIMEOUT_MS,
    );
    this.#contexts.set(symbol, { at: now, value });
    value.catch(() => this.#contexts.delete(symbol));
    return value;
  }

  // The rows IBKR lists first, then the scan cancelled (take): no standing subscription, IBKR holding 10 at most. Each
  // row's name and primary exchange from its details, which the scanner leaves out.
  scan(code: ScanCode, market: ScanMarket): Promise<ScanRow[]> {
    return this.#whileConnected(async () => {
      const update = await firstValueFrom(
        this.#ib.getMarketScanner({ instrument: ScanInstrument.STK, scanCode: IbkrScanCode[code], numberOfRows: SCAN_ROWS, ...SCAN_LOCATIONS[market] }).pipe(take(1), timeout(SCAN_TIMEOUT_MS)),
      ).catch((failure: unknown) => {
        throw new Error(typeof (failure as { code?: unknown } | null)?.code === 'number' ? t(SCAN_REFUSED, { reason: textOf(failure) }) : NO_ANSWER);
      });
      const ranked = [...update.all.values()].sort((a, b) => a.rank - b.rank);
      return Promise.all(
        ranked.flatMap(({ rank, contract: { contract } }) => {
          const { conId, symbol, currency } = contract;
          if (!conId || !symbol || !isCurrency(currency)) return [];
          return [
            this.#ib.getContractDetails({ conId }).then(
              ([detail]) => ({ rank: rank + 1, symbol, name: detail?.longName ?? symbol, currency, exchange: detail?.contract.primaryExch ?? contract.exchange ?? '' }),
              () => ({ rank: rank + 1, symbol, name: symbol, currency, exchange: contract.exchange ?? '' }),
            ),
          ];
        }),
      );
    }, SCAN_TIMEOUT_MS + BROKER_ANSWER_MS);
  }

  async bars(symbol: string, period: Period, to?: number, session: ChartSession = 'regular'): Promise<Bar[]> {
    const tracked = this.#tracked.get(symbol);
    if (!isServed(period)) return foldedPage(this, symbol, foldOf(period, marketDayOf(tracked)), to, session);
    // IBKR takes no end date for a continuous future: its history is the one page asked without, its start lies there.
    if (!tracked || (to !== undefined && tracked.contract.secType === SecType.CONTFUT)) return [];
    const raw = await this.#whileConnected(
      () => historicalData(this.#ib, tracked.contract, to === undefined ? undefined : ibkrDateTime(to), PAGE_DURATION[period], BAR_SIZE[period], sessionOf(tracked.contract, session)),
      HISTORY_TIMEOUT_MS,
    ).catch((failure: unknown) => {
      // Asked for bars before the stock's first: the start of its history, not a failure.
      if (isEndOfHistory(failure)) return [];
      throw describeIbkrFailure(failure);
    });
    const bars = raw.flatMap((entry) => {
      const bar = toBar(entry);
      return bar && (to === undefined || isBefore(bar, to, period)) ? [bar] : [];
    });
    return isCrypto(tracked.contract) ? withoutBadPrints(bars) : bars;
  }

  // A cryptocurrency's bar in progress, its lone wicks brought back against the bars before it (`bad-prints.ts`); any
  // other instrument's as it comes.
  #liveClean(contract: Contract, symbol: string, period: Period, session: ChartSession): (bar: Bar) => Bar {
    if (!isCrypto(contract)) return (bar) => bar;
    let before: Bar[] = [];
    let current: Bar | null = null;
    void this.bars(symbol, period, undefined, session).then(
      (bars) => (before = bars),
      () => undefined,
    );
    return (bar) => {
      if (current && bar.time > current.time) before = [...before.filter((each) => each.time < current!.time), current].slice(-LIVE_CONTEXT);
      current = bar;
      return liveWithoutBadPrints(before.filter((each) => each.time < bar.time), bar);
    };
  }

  tradingHours(symbol: string): TradingHours | null {
    return this.#tracked.get(symbol)?.hours ?? null;
  }

  // IBKR's live updates are of all hours (the library asks them so): a regular chart takes them as they come.
  onBar(symbol: string, period: Period, listener: (bar: Bar) => void, session: ChartSession = 'regular'): () => void {
    const tracked = this.#tracked.get(symbol);
    if (!isServed(period)) return onFoldedBar(this, symbol, foldOf(period, marketDayOf(tracked)), listener, session);
    if (!tracked) return () => {};
    const clean = this.#liveClean(tracked.contract, symbol, period, session);
    if (tracked.instrument.quotes === 'realtime') {
      // IBKR's live bars come from every hour whatever the history asked: on the regular session, the ones outside it
      // are dropped, as the history leaves them out; the quote carries the price traded then.
      const subscription = resilient(() =>
        this.#ib.getHistoricalDataUpdates(tracked.contract, BAR_SIZE[period], whatFor(tracked.contract), DATES_AS_EPOCH),
      ).subscribe((entry) => {
        const bar = toBar(entry);
        if (!bar) return;
        if (session === 'regular' && isStock(tracked.contract) && tracked.hours && sessionAt(tracked.hours, bar.time) !== null && sessionAt(tracked.hours, bar.time) !== 'regular') return;
        listener(clean(bar));
      });
      return () => subscription.unsubscribe();
    }
    const poll = async () => {
      const latest = await this.#whileConnected(
        () => historicalData(this.#ib, tracked.contract, undefined, LATEST_DURATION[period], BAR_SIZE[period], sessionOf(tracked.contract, session)),
        HISTORY_TIMEOUT_MS,
      ).catch(() => []);
      const last = latest.at(-1);
      const bar = last && toBar(last);
      if (bar) listener(clean(bar));
    };
    const timer = setInterval(poll, DELAYED_POLL_MS);
    return () => clearInterval(timer);
  }

  onAccount(listener: (account: BrokerAccount) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  async executions(): Promise<BrokerExecution[]> {
    // The desk's account only: a login managing several would mix their trades in one journal.
    const filter = { acctCode: this.#accountId };
    const [details, commissions] = await Promise.all([
      this.#whileConnected(() => this.#ib.getExecutionDetails(filter), BROKER_ANSWER_MS),
      this.#whileConnected(() => this.#ib.getCommissionReport(filter), BROKER_ANSWER_MS),
    ]);
    // A London fill in pence waits until its stock is followed (#unitOf). ponytail: one bought and sold elsewhere (TWS)
    // on a stock never followed stays out; the Flex statement brings it in.
    const raw = details.map(({ contract, execution }) => ({
      ...execution,
      secType: String(contract.secType),
      symbol: deskSymbol(contract),
      currency: this.#unitOf(contract),
    }));
    return toExecutions(raw, commissions, this.#summary.fxToBase);
  }

  // One placement at a time: brackets sent together would get the same next order id, a resend racing its first
  // attempt would not find it among the open orders yet, and a close would take a placement's id.
  #queued<T>(work: () => Promise<T>): Promise<T> {
    const queued = this.#placing.then(work);
    this.#placing = queued.catch(() => undefined);
    return queued;
  }

  // The next order id IBKR gives, never one the desk already used this session.
  async #nextOrderId(): Promise<number> {
    return Math.max(await this.#whileConnected(() => this.#ib.getNextValidOrderId(), BROKER_ANSWER_MS), ORDER_ID_FLOOR, this.#lastOrderId + 1);
  }

  // The orders of a placement acknowledged: every `required` one listed, none of `ids` dead. The legs of a bracket are
  // listed only once IBKR took the whole of it, and stay listed when the entry fills at once; an entry alone may
  // leave the list first, filled.
  // `orFilled`: an order alone at the market leaves the open orders as it fills, often before it is read: its fills
  // acknowledge it. A leg refused beside legs IBKR took (a half-refused bracket) takes them down before the refusal is
  // raised: the trader is told nothing was placed, and nothing is.
  #legsAcknowledged(ids: readonly number[], required: readonly number[], orFilled = false): Promise<void> {
    return this.#confirm([...ids], async (open) => {
      const listed = ids.map((id) => open.find((o) => o.orderId === id));
      const dead = listed.find((leg) => leg && isDead(leg));
      if (dead) {
        for (const leg of listed) if (leg && !isDead(leg)) this.#ib.cancelOrder(leg.orderId);
        throw new OrderRefused(t('order refused by the broker ({status})', { status: String(dead.orderState.status) }));
      }
      if (required.every((id) => open.some((o) => o.orderId === id))) return true;
      return orFilled && (await this.#filledQty(ids[0]!)) > 0;
    });
  }

  placeBracket(order: BracketOrder): Promise<PlacedOrder> {
    return this.#queued(() => this.#placeBracket(order));
  }

  async #placeBracket(order: BracketOrder): Promise<PlacedOrder> {
    const tracked = this.#tracked.get(order.symbol);
    if (!tracked) throw new Error(t('Stock not followed: {symbol}', { symbol: order.symbol }));
    const existing = this.#placed.get(order.ref) ?? (await this.#whileConnected(() => this.#findPlaced(order.ref), BROKER_ANSWER_MS));
    if (existing) return existing;

    const parentId = await this.#nextOrderId();
    const exit = order.side === 'LONG' ? OrderAction.SELL : OrderAction.BUY;
    const entry: Order = {
      action: order.side === 'LONG' ? OrderAction.BUY : OrderAction.SELL,
      totalQuantity: order.qty,
      orderType: ENTRY_TYPE[order.orderType],
      ...(order.orderType === 'LMT' ? { lmtPrice: order.entry } : {}),
      ...(order.orderType === 'STP' ? { auxPrice: order.entry } : {}),
      // Outside regular hours when asked: a limit only. A market order IBKR holds for the open; a plain stop would
      // trigger on a pre-market print and wait for the open as a market order.
      ...(order.outsideRth && order.orderType === 'LMT' ? { outsideRth: true } : {}),
      // The entry for the day unless asked until cancelled; its stop and target stay until cancelled either way: IBKR
      // takes children of another time in force, and cancels them with an entry that expires unfilled.
      tif: order.tif ?? TimeInForce.DAY,
      orderRef: order.ref,
      account: this.#accountId,
      transmit: false,
    };
    const target: Order = {
      action: exit,
      totalQuantity: order.qty,
      orderType: IbkrOrderType.LMT,
      lmtPrice: order.target,
      ...(order.outsideRth ? { outsideRth: true } : {}),
      parentId,
      tif: TimeInForce.GTC,
      orderRef: order.ref,
      account: this.#accountId,
      transmit: false,
    };
    const stop: Order = {
      action: exit,
      totalQuantity: order.qty,
      ...stopFields(order.stop, order.trail),
      parentId,
      tif: TimeInForce.GTC,
      orderRef: order.ref,
      account: this.#accountId,
      transmit: true,
    };
    this.#lastOrderId = parentId + 2;
    const ids = [parentId, parentId + 1, parentId + 2];
    const acknowledged = this.#legsAcknowledged(ids, ids.slice(1));
    this.#ib.placeOrder(parentId, tracked.contract, entry);
    this.#ib.placeOrder(parentId + 1, tracked.contract, target);
    this.#ib.placeOrder(parentId + 2, tracked.contract, stop);
    await acknowledged;
    const placed = { brokerOrderId: String(parentId) };
    this.#placed.set(order.ref, placed);
    void this.#refreshOrders();
    return placed;
  }

  placeSingle(order: SingleOrder): Promise<PlacedOrder> {
    return this.#queued(() => this.#placeSingle(order));
  }

  placeExitPair(order: ExitPair): Promise<PlacedOrder> {
    return this.#queued(() => this.#placeExitPair(order));
  }

  // A target and a stop of one size on shares held, in one OCA group of their own: no parent, the one filled takes the
  // other with it (ocaType 2, with overfill protection: a leg filled in part reduces the other in proportion, filled in
  // full it cancels it; verified on the paper account, 23 Nov. 2026). IBKR counts the group once: no short sale in its
  // eyes. Legs of two sizes would not do: IBKR's reduction is a proportion, a target filled in full cancels the whole
  // stop, however big. A stop on more shares than the target is two orders, the pair's and one alone for the rest.
  async #placeExitPair(order: ExitPair): Promise<PlacedOrder> {
    const tracked = this.#tracked.get(order.symbol);
    if (!tracked) throw new Error(t('Stock not followed: {symbol}', { symbol: order.symbol }));
    const existing = this.#placed.get(order.ref) ?? (await this.#whileConnected(() => this.#findPlaced(order.ref), BROKER_ANSWER_MS));
    if (existing) return existing;

    const targetId = await this.#nextOrderId();
    const stopId = targetId + 1;
    this.#lastOrderId = stopId;
    const acknowledged = this.#legsAcknowledged([targetId, stopId], [targetId, stopId]);
    const shared = {
      action: order.action === 'BUY' ? OrderAction.BUY : OrderAction.SELL,
      totalQuantity: order.qty,
      tif: TimeInForce.GTC,
      orderRef: order.ref,
      account: this.#accountId,
      ocaGroup: `oca-${order.ref}`,
      ocaType: 2,
    };
    // Each one transmitted on its own: with no parent, an order held back (transmit false) is never sent, IBKR waits
    // for a child that never comes. The OCA group alone ties them.
    // Outside regular hours: the target, and the stop only as a stop limit.
    const extended = order.outsideRth ? { outsideRth: true } : {};
    this.#ib.placeOrder(targetId, tracked.contract, { ...shared, ...extended, orderType: IbkrOrderType.LMT, lmtPrice: order.target, transmit: true });
    this.#ib.placeOrder(stopId, tracked.contract, { ...shared, ...(order.stopLimit != null ? { ...extended, orderType: IbkrOrderType.STP_LMT, auxPrice: order.stop, lmtPrice: order.stopLimit } : stopFields(order.stop, order.trail)), transmit: true });
    await acknowledged;
    const placed = { brokerOrderId: String(targetId) };
    this.#placed.set(order.ref, placed);
    void this.#refreshOrders();
    return placed;
  }

  async #placeSingle(order: SingleOrder): Promise<PlacedOrder> {
    const tracked = this.#tracked.get(order.symbol);
    if (!tracked) throw new Error(t('Stock not followed: {symbol}', { symbol: order.symbol }));
    const existing = this.#placed.get(order.ref) ?? (await this.#whileConnected(() => this.#findPlaced(order.ref), BROKER_ANSWER_MS));
    if (existing) return existing;

    const orderId = await this.#nextOrderId();
    // Its stop and its target, as a bracket's: children of it, the last one sent transmits them all.
    const legs: { orderType: IbkrOrderType; lmtPrice?: number; auxPrice?: number }[] = [
      ...(order.target != null ? [{ orderType: IbkrOrderType.LMT, lmtPrice: order.target }] : []),
      ...(order.stop != null ? [{ orderType: IbkrOrderType.STP, auxPrice: order.stop }] : []),
    ];
    const ids = [orderId, ...legs.map((_, i) => orderId + 1 + i)];
    this.#lastOrderId = ids.at(-1)!;
    const acknowledged = this.#legsAcknowledged(ids, legs.length === 0 ? ids : ids.slice(1), legs.length === 0 && order.orderType === 'MKT');
    // A cryptocurrency, as IBKR takes it: at the market at once or not at all, bought for an amount; a limit buy at once
    // or not at all too (a resting one is refused), a limit sale until cancelled.
    const crypto = isCrypto(tracked.contract);
    const amount = crypto && order.action === 'BUY' && order.orderType === 'MKT' && order.cashQty != null;
    this.#ib.placeOrder(orderId, tracked.contract, {
      action: order.action === 'BUY' ? OrderAction.BUY : OrderAction.SELL,
      totalQuantity: amount ? 0 : order.qty,
      ...(amount ? { cashQty: order.cashQty! } : {}),
      orderType: ENTRY_TYPE[order.orderType],
      ...(order.orderType === 'LMT' && order.price !== null ? { lmtPrice: order.price } : {}),
      ...(order.orderType === 'STP' && order.price !== null ? stopFields(order.price, order.trail) : {}),
      ...(order.orderType === 'STPLMT' && order.price !== null && order.limitPrice != null ? { auxPrice: order.price, lmtPrice: order.limitPrice } : {}),
      ...(order.outsideRth && (order.orderType === 'LMT' || order.orderType === 'STPLMT') ? { outsideRth: true } : {}),
      // A stop or a limit stays until cancelled unless asked for the day; one at the market goes today or not at all.
      tif: crypto ? (order.orderType === 'MKT' || order.action === 'BUY' ? TimeInForce.IOC : TimeInForce.GTC) : order.orderType === 'MKT' ? TimeInForce.DAY : (order.tif ?? TimeInForce.GTC),
      orderRef: order.ref,
      account: this.#accountId,
      transmit: legs.length === 0,
    });
    legs.forEach((leg, i) =>
      this.#ib.placeOrder(orderId + 1 + i, tracked.contract, {
        action: order.action === 'BUY' ? OrderAction.SELL : OrderAction.BUY,
        totalQuantity: order.qty,
        ...leg,
        ...(order.outsideRth && leg.orderType === IbkrOrderType.LMT ? { outsideRth: true } : {}),
        parentId: orderId,
        tif: TimeInForce.GTC,
        orderRef: order.ref,
        account: this.#accountId,
        transmit: i === legs.length - 1,
      }),
    );
    try {
      await acknowledged;
    } catch (failure) {
      // A limit filled at once can leave the open orders before they are read: its fill tells it left.
      if (failure instanceof OrderRefused || !(await this.#filledToday(orderId))) throw failure;
    }
    const placed = { brokerOrderId: String(orderId) };
    this.#placed.set(order.ref, placed);
    void this.#refreshOrders();
    return placed;
  }

  // The bracket already at IBKR under this ref. A refused one stays listed a while, dead: it is no placed order, and a
  // resend places it again. One with a leg alive and another dead is at IBKR all the same, broken: the trader is told.
  placedUnder(ref: string): Promise<PlacedOrder | null> {
    return this.#placed.get(ref) ? Promise.resolve(this.#placed.get(ref)!) : this.#whileConnected(() => this.#findPlaced(ref), BROKER_ANSWER_MS);
  }

  async #findPlaced(ref: string): Promise<PlacedOrder | null> {
    const legs = (await this.#ib.getAllOpenOrders()).filter((o) => o.order.orderRef === ref);
    const open = legs.find((o) => !isDead(o));
    if (open) {
      const dead = legs.find(isDead);
      if (dead) this.#notice(t('IBKR refused part of order {ref} ({status}): check that its stop is in place.', { ref: ref.slice(0, REF_SHOWN), status: String(dead.orderState.status) }));
      return { brokerOrderId: String(open.order.parentId || open.orderId) };
    }
    const executed = (await this.#ib.getExecutionDetails({ acctCode: this.#accountId })).find((e) => e.execution.orderRef === ref);
    return executed?.execution.orderId === undefined ? null : { brokerOrderId: String(executed.execution.orderId) };
  }

  async cancelOrder(id: string): Promise<void> {
    const target = await this.#ownOpenOrder(id);
    const { orderId } = target;
    let cancelled = false;
    const gone = this.#confirm(
      [orderId],
      (open) => {
        const order = open.find((o) => o.orderId === orderId);
        cancelled ||= order !== undefined && CANCELLED_STATUSES.has(String(order.orderState.status));
        return order === undefined || isDead(order);
      },
      CANCEL_NOTICES,
      true,
    );
    // The order itself, and the legs of its bracket with an entry: none of it is IBKR's own doing. Its OCA sibling is
    // not marked: cancelled by IBKR on its own, with the position still open, the trader must hear of it.
    const mine = this.#openOrders.filter((o) => o.orderId === orderId || o.order.parentId === orderId).map((o) => o.orderId);
    for (const each of mine) this.#cancelling.add(each);
    this.#ib.cancelOrder(orderId);
    try {
      await gone;
    } catch (failure) {
      // Filled before the cancel reached it ("cannot be cancelled, state: Filled"): no cancellation, said as such.
      if (failure instanceof OrderRefused && /filled/i.test(failure.message)) throw new Error('Order filled before its cancellation.', { cause: failure });
      throw failure;
    } finally {
      // Read once more with the marks on, so the cancellation is not taken for IBKR's doing; then the marks go.
      await this.#refreshOrders();
      for (const each of mine) this.#cancelling.delete(each);
    }
    // Gone from the list without a word of its cancellation: it may have filled first, which is no cancellation.
    if (!cancelled && (await this.#filledToday(orderId))) throw new Error('Order filled before its cancellation.');
  }

  closePosition(symbol: string): Promise<PlacedOrder> {
    return this.#queued(() => this.#closePosition(symbol));
  }

  async #closePosition(symbol: string): Promise<PlacedOrder> {
    const tracked = this.#tracked.get(symbol);
    if (!tracked) throw new OrderRefused(t('Stock not followed: {symbol}', { symbol }));
    const { conId } = tracked.contract;
    const held = () => this.#positions.find((p) => p.contract.conId === conId)?.pos ?? 0;
    if (held() === 0) throw new OrderRefused(t('No {symbol} position to close.', { symbol }));
    // Its target first, its stop last: the position keeps its stop until the close is the next thing sent. Still
    // working, IBKR would count them with the close as shares to sell, and on a stock it cannot lend refuse the lot as
    // a short sale (ANT, 19 Nov. 2026). A leg that fills meanwhile (the stop hit) is no failure: the position is read
    // again before the close, and sized to what is left.
    const legs = this.#openOrders.filter((o) => o.contract.conId === conId && o.order.clientId === this.#clientId && !isDead(o)).sort((a, b) => Number(isStopOrder(a)) - Number(isStopOrder(b)));
    let filledMeanwhile = false;
    for (const leg of legs) {
      try {
        await this.cancelOrder(String(leg.order.permId || leg.orderId));
      } catch (failure) {
        const message = messageOf(failure);
        // Gone already (cancelled with its OCA sibling): nothing left to cancel.
        if (failure instanceof OrderGone) continue;
        if (message === 'Order filled before its cancellation.') {
          filledMeanwhile = true;
          continue;
        }
        throw new OrderRefused(t('{what} on {symbol} could not be cancelled before closing the position ({reason}): it is still in place, and nothing was sold.', { what: LEVEL_COPY[isStopOrder(leg) ? 'stop' : 'target'].subject, symbol, reason: message }));
      }
    }
    // The shares still held, after a fill during the cancels has reached the position stream.
    if (filledMeanwhile) await sleep(POSITION_SETTLE_MS);
    const qty = held();
    if (qty === 0) throw new OrderRefused(t('{symbol} was already closed by its stop: nothing to sell.', { symbol }));
    const orderId = await this.#nextOrderId();
    this.#lastOrderId = orderId;
    // Taken once its own fills cover the shares, or IBKR lists it filled: the position stream alone may lag, and a
    // close that filled must never be sent again.
    const done = this.#confirm([orderId], async (open) => {
      const listed = open.find((o) => o.orderId === orderId);
      if (listed && isDead(listed)) throw new OrderRefused(t('closing refused by the broker ({status})', { status: String(listed.orderState.status) }));
      if (listed && String(listed.orderState.status) === FILLED_STATUS) return true;
      return (await this.#filledQty(orderId)) >= Math.abs(qty);
    });
    this.#ib.placeOrder(orderId, tracked.contract, {
      action: qty > 0 ? OrderAction.SELL : OrderAction.BUY,
      totalQuantity: Math.abs(qty),
      orderType: IbkrOrderType.MKT,
      tif: TimeInForce.DAY,
      orderRef: `close-${symbol}`,
      account: this.#accountId,
      transmit: true,
    });
    try {
      await done;
    } catch (failure) {
      // The legs are gone and the shares still held: said in red until a stop is placed again.
      if (legs.length > 0) {
        this.#notice(
          failure instanceof OrderRefused
            ? t('Closing {symbol} was refused after its stop and target were cancelled: the position is unprotected, place a new stop.', { symbol })
            : t('Closing {symbol} was not confirmed ({reason}): its stop and target were cancelled, so check the position and place a new stop.', { symbol, reason: messageOf(failure) }),
        );
      }
      throw failure;
    }
    void this.#refreshOrders();
    return { brokerOrderId: String(orderId) };
  }

  // The shares of an order filled today, from the account's own fills.
  async #filledQty(orderId: number): Promise<number> {
    const fills = await this.#whileConnected(() => this.#ib.getExecutionDetails({ acctCode: this.#accountId }), BROKER_ANSWER_MS).catch(() => []);
    return fills.filter((e) => e.execution.orderId === orderId).reduce((sum, e) => sum + Number(e.execution.shares ?? 0), 0);
  }

  async #filledToday(orderId: number): Promise<boolean> {
    return (await this.#filledQty(orderId)) > 0;
  }

  // A fresh order with the fields the desk sets, its bracket's OCA group and its account kept: an order read back from
  // IBKR carries attributes it refuses on resubmission, and one rebuilt without its group would outlive its sibling's
  // fill and open a position the other way.
  #resubmitted({ order }: OpenOrder, patch: Partial<Order>): Order {
    return {
      action: order.action,
      totalQuantity: order.totalQuantity,
      orderType: order.orderType,
      tif: order.tif,
      parentId: order.parentId,
      orderRef: order.orderRef,
      ...(order.ocaGroup ? { ocaGroup: order.ocaGroup, ocaType: order.ocaType } : {}),
      account: this.#accountId,
      ...(order.orderType === IbkrOrderType.STP
        ? { auxPrice: order.auxPrice }
        : order.orderType === IbkrOrderType.STP_LMT
          ? { auxPrice: order.auxPrice, lmtPrice: order.lmtPrice }
          : order.orderType === IbkrOrderType.TRAIL
            ? { trailStopPrice: order.trailStopPrice, ...(order.trailingPercent !== undefined ? { trailingPercent: order.trailingPercent } : { auxPrice: order.auxPrice }) }
            : { lmtPrice: order.lmtPrice }),
      // Kept through every change: a stop moved must not lose its extended hours.
      ...(order.outsideRth ? { outsideRth: true } : {}),
      transmit: true,
      ...patch,
    };
  }

  async changeOrderPrice(id: string, price: number): Promise<void> {
    const open = await this.#ownOpenOrder(id);
    const { orderId, order, contract } = open;
    // A trailing stop moved starts again from the new level, at the same distance.
    const trailing = order.orderType === IbkrOrderType.TRAIL;
    const stop = order.orderType === IbkrOrderType.STP || order.orderType === IbkrOrderType.STP_LMT;
    if (!stop && !trailing && order.orderType !== IbkrOrderType.LMT) throw new Error(t('Only limit and stop orders change here ({type}).', { type: String(order.orderType) }));
    const priceOf = (o: Order) => (trailing ? o.trailStopPrice : stop ? o.auxPrice : o.lmtPrice);
    // A stop limit moved keeps its limit at the same distance from its stop.
    const limitWith = order.orderType === IbkrOrderType.STP_LMT && order.lmtPrice != null && order.auxPrice != null ? { lmtPrice: Number((order.lmtPrice + (price - order.auxPrice)).toFixed(4)) } : {};
    const changed = this.#resubmitted(open, trailing ? { trailStopPrice: price } : stop ? { auxPrice: price, ...limitWith } : { lmtPrice: price });
    const applied = this.#confirm(
      [orderId],
      (open) => open.some((o) => o.orderId === orderId && Math.abs((priceOf(o.order) ?? Number.NaN) - price) < PRICE_TOLERANCE),
      NO_NOTICES,
      true,
    );
    this.#ib.placeOrder(orderId, contract, changed);
    await applied;
    void this.#refreshOrders();
  }

  // Its quantity alone, the order's other fields as IBKR holds them.
  async changeOrderQty(id: string, qty: number): Promise<void> {
    const open = await this.#ownOpenOrder(id);
    const { orderId, contract } = open;
    const applied = this.#confirm([orderId], (listed) => listed.some((o) => o.orderId === orderId && Number(o.order.totalQuantity) === qty), NO_NOTICES, true);
    this.#ib.placeOrder(orderId, contract, this.#resubmitted(open, { totalQuantity: qty }));
    await applied;
    void this.#refreshOrders();
  }

  async #ownOpenOrder(id: string): Promise<OpenOrder> {
    await this.#refreshOrders();
    const found = this.#openOrders.find((o) => String(o.order.permId || o.orderId) === id && o.order.clientId === this.#clientId);
    if (!found) throw new OrderGone(t('Order not found among the desk’s: {id}', { id }));
    return found;
  }

  // getOpenOrders() ends with its first snapshot and never reports later changes: poll the open orders until `applied`
  // says IBKR took the request. An error on one of `orderIds` is a refusal once none of them shows alive a moment later:
  // its number may be another request's. Neither taken nor refused in time, the outcome stays unknown.
  // `atOnce`: for a change or a cancel of an order that keeps standing, an error on its id is the refusal itself,
  // there is nothing to wait for.
  async #confirm(orderIds: number[], applied: (open: OpenOrder[]) => boolean | Promise<boolean>, notices = NO_NOTICES, atOnce = false): Promise<void> {
    // Set by the error stream, read by the loop: typed apart, or the compiler takes it for never set.
    let refusal = null as { message: string; at: number } | null;
    const errors = this.#ib.errorSubject
      .pipe(filter((e) => orderIds.includes(e.reqId) && !isWarning(e.code, e.error) && !notices.has(e.code)))
      .subscribe((e) => {
        refusal ??= { message: `${e.code} ${e.error.message}`, at: Date.now() };
      });
    const deadline = Date.now() + ORDER_ACK_TIMEOUT_MS;
    try {
      while (Date.now() < deadline) {
        const open = await this.#whileConnected(() => this.#ib.getAllOpenOrders(), ORDER_ACK_TIMEOUT_MS);
        if (await applied(open)) return;
        const alive = open.some((o) => orderIds.includes(o.orderId) && !isDead(o));
        if (refusal && (atOnce || (!alive && Date.now() - refusal.at >= REFUSAL_SETTLE_MS))) throw new OrderRefused(t('refused by the broker ({reason})', { reason: refusal.message }));
        await sleep(ACK_POLL_MS);
      }
      throw new Error(refusal ? `${NOT_CONFIRMED} (${refusal.message})` : NOT_CONFIRMED);
    } catch (failure) {
      throw failure instanceof OrderRefused ? failure : describeIbkrFailure(failure);
    } finally {
      errors.unsubscribe();
    }
  }

  #emit(): void {
    const snapshot = this.account();
    for (const listener of this.#listeners) listener(snapshot);
  }

  accountId(): string {
    return this.#accountId;
  }

  // The working orders read again from IBKR, after the brackets already in the placement queue.
  async syncOrders(): Promise<void> {
    await this.#placing;
    return this.#refreshOrders();
  }

  async #refreshOrders(): Promise<void> {
    const before = this.#openOrders;
    try {
      const open = await this.#whileConnected(() => this.#ib.getAllOpenOrders(), BROKER_ANSWER_MS);
      // The account's own: a login managing several would list the others' too.
      this.#openOrders = open.filter((o) => !o.order.account || o.order.account === this.#accountId);
      this.#ordersAt = Date.now();
    } catch {
      // Kept as they were, aging: past ORDERS_STALE_MS the desk counts itself cut off.
    }
    this.#noticeChanges(before);
    this.#fitToPositions();
    this.#emit();
  }

  #notice(message: string): void {
    this.#notices = [{ at: Date.now(), message }, ...this.#notices].slice(0, NOTICES_KEPT);
  }

  // What IBKR did on its own to the desk's orders since the last reading: refused one, or cancelled the stop or target
  // of a position still held. The desk's own cancellations, a stop cancelled by its target's fill, or an entry expiring
  // at the close say nothing.
  #noticeChanges(before: readonly OpenOrder[]): void {
    const wasAlive = new Set(before.filter((o) => !isDead(o)).map((o) => o.orderId));
    for (const o of this.#openOrders) {
      if (!wasAlive.has(o.orderId) || !isDead(o) || o.order.clientId !== this.#clientId || this.#cancelling.has(o.orderId)) continue;
      const symbol = this.#symbolOf(o.contract.conId) ?? o.contract.symbol ?? '?';
      const level: PlanLevel = !o.order.parentId && !o.order.ocaGroup ? 'entry' : isStopOrder(o) ? 'stop' : 'target';
      const what = LEVEL_COPY[level].object;
      const held = this.#positions.some((p) => p.contract.conId === o.contract.conId && p.pos !== 0);
      if (String(o.orderState.status) === INACTIVE_STATUS) this.#notice(t('IBKR refused {what} of {symbol} (order {id}).', { what, symbol, id: o.orderId }));
      else if (held && level !== 'entry') this.#notice(t('IBKR cancelled {what} of {symbol} (order {id}) with the position open: check its protection.', { what, symbol, id: o.orderId }));
    }
  }

  // An entry filled in part then expired at the close leaves its stop and target at the whole quantity: past the
  // position, a stop hit would open one the other way. Alone on the stock and still too big a minute later, they are cut
  // down to the shares held; with several brackets on it, or none held, the trader is told.
  #fitToPositions(): void {
    if (!this.#positionsKnown) return;
    const { orders, positions } = this.account();
    const now = Date.now();
    const over = new Set<number>();
    for (const symbol of new Set(orders.filter((o) => o.ownedByDesk).map((o) => o.symbol))) {
      const mine = orders.filter((o) => o.symbol === symbol && o.ownedByDesk);
      if (mine.some((o) => o.role === 'entry')) continue;
      const held = Math.abs(positions.find((p) => p.symbol === symbol)?.qty ?? 0);
      const stops = mine.filter((o) => o.role === 'stop');
      const legs = mine.filter((o) => o.role !== 'entry' && o.qty > held);
      if (stops.reduce((sum, o) => sum + o.qty, 0) <= held || legs.length === 0) continue;
      for (const leg of legs) {
        const open = this.#openOrders.find((o) => String(o.order.permId || o.orderId) === leg.id);
        if (!open) continue;
        over.add(open.orderId);
        const since = this.#overSince.get(open.orderId) ?? now;
        this.#overSince.set(open.orderId, since);
        if (now - since < FIT_DELAY_MS) continue;
        const key = `${open.orderId}:${held}`;
        if (this.#noticed.has(key)) continue;
        this.#noticed.add(key);
        if (held === 0) {
          this.#notice(t('{what} on {symbol} has no position left to cover: if it fills, it would open one. Cancel it.', { what: LEVEL_COPY[leg.role].subject, symbol }));
          continue;
        }
        // With several stops, the largest is cut to what the others leave; the rest stay as they are.
        const others = leg.role === 'stop' ? stops.filter((o) => o.id !== leg.id).reduce((sum, o) => sum + o.qty, 0) : 0;
        const largest = leg.role !== 'stop' || stops.every((o) => o.qty <= leg.qty);
        const fit = Math.max(0, held - others);
        if (!largest || fit === 0) {
          this.#notice(t('The stops of {symbol} cover more than the {held} shares held: adjust them.', { symbol, held }));
          continue;
        }
        this.#ib.placeOrder(open.orderId, open.contract, this.#resubmitted(open, { totalQuantity: fit }));
        // Told once IBKR shows the cut; not taken, the next pass tries again.
        void this.#confirm([open.orderId], (listed) => listed.some((o) => o.orderId === open.orderId && Number(o.order.totalQuantity) === fit)).then(
          () => this.#notice(t('{what} on {symbol} reduced to {held} shares: the entry only filled in part.', { what: LEVEL_COPY[leg.role].label, symbol, held: fit })),
          () => this.#noticed.delete(key),
        );
      }
    }
    for (const id of this.#overSince.keys()) if (!over.has(id)) this.#overSince.delete(id);
  }

  async #trackPositions(): Promise<void> {
    const known = new Set([...this.#tracked.values()].map((t) => t.contract.conId));
    for (const position of this.#positions) {
      const conId = position.contract.conId;
      if (!conId || position.pos === 0 || !isStock(position.contract) || known.has(conId) || this.#tracking.has(conId)) continue;
      this.#tracking.add(conId);
      try {
        const tracked = await this.#whileConnected(() => track(this.#ib, { conId }), FOLLOW_TIMEOUT_MS);
        this.#tracked.set(tracked.instrument.symbol, tracked);
        this.#followQuote(tracked);
        this.#emit();
      } catch {
        this.#tracking.delete(conId);
      }
    }
  }

  async #followAccount(): Promise<void> {
    const update = (patch: Partial<Summary>) => {
      this.#summary = { ...this.#summary, ...patch };
      this.#emit();
    };

    // IBApiNext also drops to disconnected when the gateway reports it lost the IBKR servers (code 1100).
    const follow = <T>(stream: Observable<T>, next: (value: T) => void) => this.#feeds.push(stream.subscribe(next));
    follow(this.#ib.connectionState, (state) => {
      const connected = state === ConnectionState.Connected;
      if (!connected) this.#positionsKnown = false;
      if (connected !== this.#summary.connected) update({ connected });
    });
    const summaries = resilient(() => this.#ib.getAccountSummary(ALL_ACCOUNTS, ACCOUNT_TAGS));
    follow(summaries, (summary) => {
      const tags = summary.all.get(this.#accountId);
      const netLiquidation = tags?.get(TAG.nav)?.entries().next().value;
      const baseCurrency = netLiquidation?.[0];
      const figure = (tag: string) => Number(tags?.get(tag)?.values().next().value?.value ?? Number.NaN);
      const balances = { ...this.#summary.balances };
      for (const [key, tag] of Object.entries(BALANCE_TAG) as [keyof typeof BALANCE_TAG, string][]) balances[key] = figure(tag);
      // Whatever currency IBKR keeps the account in is taken as it is: its figures are in it.
      if (isCurrencyCode(baseCurrency)) this.#baseKnown = true;
      const base = isCurrencyCode(baseCurrency) ? baseCurrency : this.#summary.baseCurrency;
      update({
        baseCurrency: base,
        nav: Number(netLiquidation?.[1].value ?? Number.NaN),
        grossPositionValue: figure(TAG.grossPositionValue),
        marginCushion: figure(TAG.cushion),
        balances,
        fxToBase: this.#rates(base),
      });
    });
    follow(resilient(() => this.#ib.getPnL(this.#accountId)), (pnl) =>
      update({
        dayPnl: pnl.dailyPnL ?? Number.NaN,
        balances: { ...this.#summary.balances, unrealizedPnl: pnl.unrealizedPnL ?? Number.NaN, realizedPnl: pnl.realizedPnL ?? Number.NaN },
      }),
    );
    follow(resilient(() => this.#ib.getAccountUpdates(this.#accountId)), (accountUpdate) => {
      const values = accountUpdate.all.value?.get(this.#accountId);
      const rates = EXCHANGE_RATE_KEYS.map((key) => values?.get(key)).find(Boolean);
      for (const currency of CURRENCIES) {
        const rate = Number(rates?.get(currency)?.value);
        if (rate > 0) this.#ledgerRates[currency] = rate;
      }
      // The cash of each currency held, the base's first: TotalCashValue adds them up, and a loan in dollars hides
      // behind euros deposited and not converted, its interest running.
      const cash = CASH_BALANCE_KEYS.map((key) => values?.get(key)).find(Boolean);
      const cashByCurrency = [...(cash?.entries() ?? [])]
        .filter(([currency]) => currency !== BASE_TOTAL)
        .map(([currency, { value }]) => ({ currency, amount: Number(value), base: Number(value) * Number(rates?.get(currency)?.value ?? Number.NaN) }))
        .filter(({ amount }) => Number.isFinite(amount) && amount !== 0)
        .sort((a, b) => Number(b.currency === this.#summary.baseCurrency) - Number(a.currency === this.#summary.baseCurrency) || a.currency.localeCompare(b.currency));
      update({ fxToBase: this.#rates(this.#summary.baseCurrency), ...(cash ? { cashByCurrency } : {}) });
    });
    // A fill changes the positions and the orders at once, but only the positions come as a stream: the orders are read
    // again before the account is told, or a position just opened would show without the stop its fill set working,
    // its risk unknown, new orders refused and an alert of a position without stop sent for nothing.
    follow(resilient(() => this.#ib.getPositions()), (update) => {
      this.#positions = positionsAfter(this.#positions, update, this.#accountId);
      this.#positionsKnown = true;
      this.#followPrices();
      void this.#refreshOrders();
      setTimeout(() => void this.#refreshOrders(), ORDERS_SETTLE_MS).unref();
      void this.#trackPositions();
    });
    await this.#refreshOrders();
    this.#ordersPoll = setInterval(() => void this.#refreshOrders(), ORDERS_POLL_MS).unref();
    await firstValueFrom(summaries.pipe(filter((s) => s.all.has(this.#accountId)), take(1), timeout(CONNECT_TIMEOUT_MS)));
  }

  // Each traded currency's rate to the base: its ledger's, else the forex venue's once the base is known; the base itself
  // at 1, the penny a hundredth of the pound.
  #rates(base: string): FxRates {
    const rates: FxRates = {};
    for (const currency of CURRENCIES) {
      const rate = !this.#baseKnown ? this.#ledgerRates[currency] : currency === base ? 1 : (this.#ledgerRates[currency] ?? this.#askedRate(currency, base));
      if (rate !== undefined && rate > 0) rates[currency] = rate;
    }
    // An account that never held Hong Kong dollars (the paper one) gets no rate for them: the dollar's, through the
    // peg, until the forex venue answers. ponytail: 7.80 in a band of 7.75 to 7.85, 0.6 % at worst on a size.
    if (!(rates.HKD! > 0) && rates.USD! > 0) rates.HKD = rates.USD! / HKD_PER_USD;
    if (rates.GBP! > 0) rates.GBX = rates.GBP! / PENCE;
    return rates;
  }

  // A currency the account never held has no rate in its ledger (the paper account holds euros alone): the forex
  // venue's last daily midpoint, asked again after an hour, the last answer kept meanwhile.
  #askedRate(currency: Currency, base: string): number | undefined {
    if (currency === 'GBX') return undefined;
    const pair = `${currency}.${base}`;
    const kept = this.#askedRates.get(pair);
    if (!kept || Date.now() - kept.at > ASKED_RATE_MS) {
      this.#askedRates.set(pair, { at: Date.now(), rate: kept?.rate ?? Number.NaN });
      void this.#askRate(currency, base).then((rate) => {
        if (!(rate > 0) || base !== this.#summary.baseCurrency) return;
        this.#askedRates.set(pair, { at: Date.now(), rate });
        this.#summary = { ...this.#summary, fxToBase: this.#rates(base) };
        this.#emit();
      });
    }
    return kept?.rate;
  }

  // IBKR lists each pair one way only (EUR.GBP, not GBP.EUR): the other way's rate is its inverse. Asked straight, not
  // through historicalData: its sharing goes by symbol, and EUR.GBP and EUR.CHF have the same.
  async #askRate(currency: string, base: string): Promise<number> {
    const midpoint = (symbol: string, quote: string) =>
      this.#whileConnected(
        () => this.#ib.getHistoricalData({ symbol, currency: quote, secType: SecType.CASH, exchange: FX_VENUE }, undefined, LAST_SESSIONS, BarSizeSetting.DAYS_ONE, WhatToShow.MIDPOINT, ALL_HOURS, DATES_AS_EPOCH),
        HISTORY_TIMEOUT_MS,
      ).then(
        (bars) => Number(bars.at(-1)?.close),
        () => Number.NaN,
      );
    const direct = await midpoint(currency, base);
    return direct > 0 ? direct : 1 / (await midpoint(base, currency));
  }

  // Portfolio prices from account updates lag by minutes; the per-position P&L stream ticks about every second.
  #followPrices(): void {
    const held = new Set(this.#positions.flatMap((p) => (p.contract.conId && p.pos !== 0 ? [p.contract.conId] : [])));
    for (const [conId, feed] of this.#priceFeeds) {
      if (held.has(conId)) continue;
      feed.unsubscribe();
      this.#priceFeeds.delete(conId);
      this.#marketPrices.delete(conId);
    }
    for (const conId of held) {
      if (this.#priceFeeds.has(conId)) continue;
      const feed = resilient(() => this.#ib.getPnLSingle(this.#accountId, '', conId)).subscribe((pnl) => {
        const price = pnl.marketValue !== undefined && pnl.position ? pnl.marketValue / pnl.position : Number.NaN;
        if (!(price > 0)) return;
        this.#marketPrices.set(conId, price);
        this.#emit();
      });
      this.#priceFeeds.set(conId, feed);
    }
  }

  #symbolOf(conId: number | undefined): string | undefined {
    return [...this.#tracked.values()].find((t) => t.contract.conId === conId)?.instrument.symbol;
  }

  // The currency the desk prices a contract in: a London stock quoted in pence (GBX), as its details say once it is
  // followed. One in pounds not followed yet has none until it is: a held stock is followed within seconds.
  #unitOf(contract: Pick<Contract, 'conId' | 'currency'>): string | undefined {
    const tracked = [...this.#tracked.values()].find((t) => t.contract.conId === contract.conId);
    return tracked?.instrument.currency ?? (contract.currency === 'GBP' ? undefined : contract.currency);
  }

  // Stocks alone: a future's or an option's cost carries its multiplier, and would distort the open risk. One whose
  // unit is not known yet counts without a cost: its risk is unknown, not none.
  #heldPositions(): HeldPosition[] {
    return this.#positions.flatMap((p) => {
      const unit = this.#unitOf(p.contract);
      if (!p.contract.conId || !isStock(p.contract) || (unit !== undefined && !isCurrency(unit))) return [];
      const avgCost = unit === undefined ? Number.NaN : inUnit(p.avgCost ?? Number.NaN, unit);
      return [{ conId: p.contract.conId, symbol: this.#symbolOf(p.contract.conId) ?? deskSymbol(p.contract) ?? '', qty: p.pos, avgCost, currency: unit ?? '' }];
    });
  }

  #openPositions(): OpenPosition[] {
    return this.#positions.flatMap((p) => {
      const { conId, symbol } = p.contract;
      const currency = this.#unitOf(p.contract);
      if (!conId || !symbol || p.pos === 0 || !isStock(p.contract) || !isCurrency(currency)) return [];
      const tracked = this.#symbolOf(conId);
      return [
        {
          symbol: tracked ?? deskSymbol(p.contract) ?? symbol,
          currency,
          qty: p.pos,
          avgCost: inUnit(p.avgCost ?? Number.NaN, currency),
          marketPrice: inUnit(this.#marketPrices.get(conId) ?? Number.NaN, currency),
          tracked: tracked !== undefined,
        },
      ];
    });
  }

  #rawOrders(): RawOrder[] {
    return rawOrdersOf(this.#openOrders, (conId) => this.#symbolOf(conId)).map((order) => ({ ...order, currency: this.#unitOf(order) }));
  }

}
