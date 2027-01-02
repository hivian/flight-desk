import { z } from 'zod';
import { t } from './text.ts';
import { MAX_TAGS, TagId } from './journal-tags.ts';

const SIDES = ['LONG', 'SHORT'] as const;
// STPLMT: a stop that places a limit once triggered, the one stop IBKR fills outside regular hours.
const ORDER_TYPES = ['LMT', 'STP', 'MKT', 'STPLMT'] as const;
// How long an order works at IBKR: the day's session, or until it fills or is cancelled.
const TIFS = ['DAY', 'GTC'] as const;
// A trailing stop's distance to the price it follows: in price, or in % of it.
const TRAIL_UNITS = ['amount', 'percent'] as const;
export const PERIODS = ['1m', '2m', '3m', '5m', '10m', '15m', '30m', '1h', '2h', '3h', '4h', '1D', '1W', '2W', '1M', '3M', '6M', '1Y'] as const;
export const PLAN_LEVELS = ['target', 'entry', 'stop'] as const;
export const DRAWING_TOOLS = [
  'segment',
  'rayLine',
  'straightLine',
  'arrow',
  'horizontalStraightLine',
  'horizontalRayLine',
  'horizontalSegment',
  'verticalStraightLine',
  'priceLine',
  'parallelStraightLine',
  'priceChannelLine',
  'pitchfork',
  'schiffPitchfork',
  'modifiedSchiffPitchfork',
  'regressionChannel',
  'fibonacciLine',
  'fibRetracement',
  'fibExtension',
  'rect',
  'priceRange',
  'simpleAnnotation',
  'simpleTag',
  'anchoredVwap',
  'elliottImpulse',
  'elliottCorrection',
  'elliottTriangle',
  'elliottCombo',
  'elliottTripleCombo',
] as const;
// How Hermes judges a closed trade against its decision: the plan, never the outcome alone.
export const REVIEW_VERDICTS = ['plan_followed', 'early_exit', 'ignored_invalidation', 'wrong_thesis', 'lucky_win'] as const;
// Hermes' notes: the week's review, the observation month's (review), the daily signal, a stock's dossier or any other
// note (note, with its symbol for a dossier), and a conversation at the desk.
export const COACHING_KINDS = ['weekly', 'review', 'signal', 'note', 'conversation'] as const;
export const LIMIT_KINDS = [
  'TRADE_RISK_PCT',
  'POSITION_PCT',
  'DAY_LOSS_PCT',
  'TRADES_PER_DAY',
  'MARGIN_CUSHION_PCT',
] as const;
// Limits that set a minimum rather than a maximum.
export const FLOOR_LIMITS: ReadonlySet<string> = new Set(['MARGIN_CUSHION_PCT']);

export const TEXT_LENGTH = { min: 3, max: 2000 };
const COACHING_LENGTH_MAX = 8000;

export const Side = z.enum(SIDES);
export type Side = z.infer<typeof Side>;
export const OrderType = z.enum(ORDER_TYPES);
export type OrderType = z.infer<typeof OrderType>;
export const Tif = z.enum(TIFS);
export type Tif = z.infer<typeof Tif>;
export const TrailUnit = z.enum(TRAIL_UNITS);
export type TrailUnit = z.infer<typeof TrailUnit>;
export const Preset = z.enum(PERIODS);
export type Preset = z.infer<typeof Preset>;
// Any other interval, the trader's own: 45m, 6h, 3D, 3W, 2M, less than a day in minutes or hours, a year at most.
const OWN_MOST = { m: 1439, h: 23, D: 365, W: 52, M: 12 } as const;
type OwnPeriod = `${number}${keyof typeof OWN_MOST}`;
const OwnPeriod = z
  .string()
  .regex(/^[1-9]\d{0,3}[mhDWM]$/)
  .refine((period) => Number.parseInt(period, 10) <= OWN_MOST[period.at(-1) as keyof typeof OWN_MOST]) as unknown as z.ZodType<OwnPeriod>;
export const Period = z.union([Preset, OwnPeriod]);
export type Period = z.infer<typeof Period>;
export const LimitKind = z.enum(LIMIT_KINDS);
export type LimitKind = z.infer<typeof LimitKind>;
// The records keep limits since removed (the open risk, the leverage): read back, they are left out.
export const isLimitKind = (kind: string): kind is LimitKind => (LIMIT_KINDS as readonly string[]).includes(kind);
// The day's lock, logged with the limits: on (1), new orders stop once the day's loss or its trades reach their limit.
export const DAY_LOCK = 'DAY_LOCK';
export type LimitChangeKind = LimitKind | typeof DAY_LOCK;
export const TradingMode = z.enum(['paper', 'live']);
export type TradingMode = z.infer<typeof TradingMode>;
// Whole shares, at least one.
const Qty = z.number().int().positive({ error: () => 'At least one share is needed.' });
// The account the desk opens: IBKR's paper or live one, or the Simulation (a simulated broker on the real US prices of
// Alpaca, its own fills and journal). The Simulation's account is a paper one; its orders carry `sim`, for none of them
// to be taken on IBKR's.
export const ACCOUNT_CHOICES = ['paper', 'live', 'sim'] as const;
export type AccountChoice = (typeof ACCOUNT_CHOICES)[number];
// The currencies the desk trades in; a stock in another is charted only (`foreignListing`). GBX is the penny: London
// quotes its stocks in pence, IBKR naming their contract in pounds (ibkr-gateway.ts, `track`).
export const CURRENCIES = ['EUR', 'USD', 'HKD', 'GBP', 'GBX', 'CHF', 'CAD', 'SEK', 'DKK', 'NOK', 'AUD', 'JPY'] as const;
// The base currency assumed before the broker says: an account in euros.
export const DEFAULT_CURRENCY: Currency = 'EUR';
const CurrencySchema = z.enum(CURRENCIES);
export type Currency = (typeof CURRENCIES)[number];
export const isCurrency = (value: unknown): value is Currency => CURRENCIES.includes(value as Currency);
// Any currency code: a listing's, one the desk trades in or another (SGD, ZAR) for a stock charted only, or the
// account's base, whichever IBKR keeps it in.
export type ListingCurrency = Currency | (string & {});
const CURRENCY_CODE = /^[A-Z]{3}$/;
export const isCurrencyCode = (value: unknown): value is ListingCurrency => typeof value === 'string' && CURRENCY_CODE.test(value);
const ListingCurrencySchema = z.string().regex(CURRENCY_CODE, { error: () => 'Unknown currency.' });
// Each traded currency's rate to the base one, absent or NaN until known.
export type FxRates = Partial<Record<Currency, number>>;
// alpaca: real prices 15 minutes late, the Simulation's market (its fills go on them); unavailable: a stock that market
// does not price (outside the US), listed without any price.
export type Quotes = 'realtime' | 'delayed' | 'alpaca' | 'unavailable';
export type PlanLevel = (typeof PLAN_LEVELS)[number];

export type PriceIncrement = { lowEdge: number; increment: number };

export type Instrument = {
  symbol: string;
  name: string;
  currency: ListingCurrency;
  exchange: string;
  // The security's ISIN, as the broker names it; null for a future, an index, or a stock without one.
  isin: string | null;
  minTick: number;
  tickBands: PriceIncrement[];
  quotes: Quotes;
  // The shares it trades by when more than one (a Hong Kong board lot: 200 for Xiaomi): every order a multiple of it.
  lotSize?: number;
};
// The shares an order of it must be a multiple of.
export const lotOf = (instrument: Pick<Instrument, 'lotSize'>) => instrument.lotSize ?? 1;
export const lotMessage = (symbol: string, lot: number) => t('{symbol} trades in lots of {lot} shares: the quantity must be a multiple.', { symbol, lot });

// A stock the broker knows, followed by the desk or not.
// A continuous future, named as on TradingView (NQ1!, ES1!): its front month, chained from roll to roll. Charted only:
// a continuous contract cannot be traded, and the sizing knows no futures multiplier.
const CONTINUOUS = /^([A-Z][A-Z0-9]*)1!$/;
// An ISIN (DK0062498333): the search looks the stock up by it rather than by name.
const ISIN = /^[A-Z]{2}[A-Z0-9]{9}\d$/;
export const isIsin = (text: string) => ISIN.test(text);
export const continuousRoot = (symbol: string) => CONTINUOUS.exec(symbol)?.[1] ?? null;
// What the search reads as one: the root followed by 1, the ! optional (nq1, ES1!).
export const continuousQuery = (query: string) => /^([A-Z][A-Z0-9]*)1!?$/.exec(query.trim().toUpperCase())?.[1] ?? null;
export const continuousSymbol = (root: string) => `${root}1!`;
// A cash index (SPX, NDX, DAX), as IBKR's IND contracts: charted only, nothing is traded on it. Its symbol carries the
// mark, so the lists and the locks tell it apart from a stock of the same ticker (SPX trades as a stock on the LSE).
const INDEX_MARK = '.IND';
export const indexSymbol = (ticker: string) => `${ticker}${INDEX_MARK}`;
export const indexTicker = (symbol: string) => (symbol.endsWith(INDEX_MARK) ? symbol.slice(0, -INDEX_MARK.length) : null);
// A cryptocurrency against the dollar, named as IBKR names it (BTC.USD), and a precious metal in spot as IBKR's London
// commodities (XAUUSD, XAGUSD): charted round the clock or nearly, as the continuous futures are.
const CRYPTO = /^([A-Z0-9]{2,10})\.USD$/;
export const cryptoSymbol = (ticker: string) => `${ticker}.USD`;
export const cryptoTicker = (symbol: string) => CRYPTO.exec(symbol)?.[1] ?? null;
const METAL = /^X(?:AU|AG|PT|PD)(?:USD|EUR)$/;
export const isMetal = (symbol: string) => METAL.test(symbol);
// A stock quoted outside the euro, the dollar and the Hong Kong dollar carries its currency after its ticker (VOD.GBP,
// BP..GBP, 7203.JPY): SHOP in Toronto is not SHOP in New York. Traded when the desk trades its currency, charted only
// otherwise, its own market's prices rather than a thin listing in euros or dollars elsewhere.
const PLAIN_TICKER: ReadonlySet<string> = new Set(['EUR', 'USD', 'HKD']);
const FOREIGN = /^([A-Z0-9][A-Z0-9. ]*)\.([A-Z]{3})$/;
export const listingSymbol = (ticker: string, currency: string) => (PLAIN_TICKER.has(currency) ? ticker : `${ticker}.${currency}`);
export const foreignListing = (symbol: string): { ticker: string; currency: string } | null => {
  const match = FOREIGN.exec(symbol);
  return match && !PLAIN_TICKER.has(match[2]!) && match[2] !== 'IND' ? { ticker: match[1]!, currency: match[2]! } : null;
};
// What is followed on the chart only, never ordered: a continuous future, a cash index, a cryptocurrency, a metal.
export const isCryptoSymbol = (symbol: string) => cryptoTicker(symbol) !== null;
// A cryptocurrency trades, in fractions, under IBKR's own rules (shared/copy.ts CRYPTO_RULES); the others are charted
// only, as a stock in a currency the desk does not trade.
export const chartOnly = (symbol: string) => {
  const foreign = foreignListing(symbol);
  return continuousRoot(symbol) !== null || indexTicker(symbol) !== null || isMetal(symbol) || (foreign !== null && !isCurrency(foreign.currency));
};
// A share, listed on a first day: a future, an index, a metal or a cryptocurrency has none, only a first bar at the broker.
export const isShare = (symbol: string) => continuousRoot(symbol) === null && indexTicker(symbol) === null && !isMetal(symbol) && !isCryptoSymbol(symbol);

// The US stock exchanges, as IBKR names a listing's primary one: their stocks trade before the open and after the close.
const US_STOCK_EXCHANGES: ReadonlySet<string> = new Set(['NASDAQ', 'NYSE', 'ARCA', 'AMEX', 'BATS', 'IEX', 'NYSE AMERICAN']);
// A stock with extended hours at IBKR (pre-market, after-hours): a US listing. Elsewhere (Euronext, Xetra, Hong Kong),
// on a future, an index, a metal or a cryptocurrency, an order has no "outside regular hours" to ask for. A stock
// priced by Alpaca is a US one, its listing unknown when found by a typed search.
export const hasExtendedHours = ({ symbol, currency, exchange, quotes }: { symbol: string; currency: string; exchange: string; quotes?: Quotes }) =>
  currency === 'USD' && (quotes === 'alpaca' || US_STOCK_EXCHANGES.has(exchange.toUpperCase())) && !chartOnly(symbol) && !isCryptoSymbol(symbol);

// A stock as a list holds it: enough to find it again at the broker.
export type WatchItem = { symbol: string; currency: ListingCurrency; primaryExchange: string };
export type SymbolMatch = { symbol: string; name: string; currency: ListingCurrency; exchange: string };

// A row of a list: a stock, or the title of a section that heads the stocks under it.
export type WatchlistRow = { kind: 'symbol'; symbol: string } | { kind: 'section'; id: string; title: string };
// A named list of followed stocks, in the trader's order; symbols are its stocks alone, rows add the sections.
export type Watchlist = { id: string; name: string; symbols: string[]; rows: WatchlistRow[] };
// How a row is named when the list is reordered: a stock by its ticker, a section by its id behind this prefix.
export const SECTION_KEY_PREFIX = 'section:';
export const rowKey = (row: WatchlistRow) => (row.kind === 'symbol' ? row.symbol : `${SECTION_KEY_PREFIX}${row.id}`);
// What every list change answers: the lists, and the stocks the engine follows now.
export type WatchlistsState = { watchlists: Watchlist[]; instruments: Instrument[] };
// The session the last trade belongs to: the exchange's regular one, before it, after it, or IBKR's overnight venue
// (US stocks, 20:00 to 03:50 New York).
const QUOTE_SESSIONS = ['regular', 'pre', 'post', 'overnight'] as const;
export type QuoteSession = (typeof QUOTE_SESSIONS)[number];
// The last price with its session, and the previous session's close, for the day's change.
// polled: read again each minute over REST, past the stream's limit (the Simulation).
export type Quote = { symbol: string; last: number; previousClose: number | null; session: QuoteSession; polled?: true };

export type Bar = {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
};

export type OpenPosition = {
  symbol: string;
  currency: Currency;
  qty: number;
  avgCost: number;
  marketPrice: number;
  tracked: boolean;
};

export type WorkingOrder = {
  id: string;
  symbol: string;
  action: 'BUY' | 'SELL';
  role: PlanLevel;
  // Null for an order at the market waiting for its market (the open): listed still, to be seen and cancelled.
  price: number | null;
  // How an entry fills, when IBKR says it in the desk's terms: a stop entry moved past the market would fill at once.
  orderType?: OrderType;
  // Its contract's currency, when the desk trades it: an entry on a stock the desk does not follow is measured all the same.
  currency?: Currency;
  qty: number;
  // Sent by this desk: IBKR lets a client cancel or change only its own orders.
  ownedByDesk: boolean;
  // Eligible outside regular hours at IBKR (pre-market, after-hours), as IBKR lists it.
  outsideRth?: boolean;
  // A stop limit's limit, the price its stop places once triggered; price is then the stop.
  limitPrice?: number | null;
  // How long it works, as IBKR lists it, when the day or until cancelled.
  tif?: Tif;
  // A trailing stop's distance; price is then its level now, as IBKR has moved it.
  trail?: Trail;
  // The bracket it belongs to, shared by its entry, stop and target, and kept once the entry has filled; null alone.
  bracket: string | null;
};

export type BrokerAccount = {
  mode: TradingMode;
  // Linked to the broker's servers; while false every figure is the last one received.
  connected: boolean;
  // Whichever IBKR keeps the account in: the desk trades from any.
  baseCurrency: ListingCurrency;
  nav: number;
  grossPositionValue: number;
  // IBKR's daily P&L as the broker sends it, on IBKR's clock; the account the desk shows counts its day from midnight in
  // the desk's zone instead (engine/src/trading/day-pnl.ts).
  dayPnl: number;
  openRiskPct: number;
  marginCushion: number;
  // The rest of IBKR's account summary, for the Performance page.
  balances?: AccountBalances;
  // The cash in each currency held, absent until IBKR has listed it.
  cashByCurrency?: CurrencyCash[];
  fxToBase: FxRates;
  positions: OpenPosition[];
  // False until IBKR has listed them, after each reconnection too: until then no position is not "none held".
  positionsKnown?: boolean;
  // The simulation's account, not IBKR's.
  simulated?: boolean;
  // The Simulation's market data source; absent at IBKR.
  feed?: MarketFeed;
  orders: WorkingOrder[];
  // What IBKR did to the desk's orders on its own (a stop cancelled, an entry refused late, a stop cut down to the
  // position), newest first: none of it would show otherwise.
  notices?: BrokerNotice[];
};
export type BrokerNotice = { at: number; message: string };
// Alpaca's stream as the Simulation holds it: its state, the stocks it streams (up to the plan's limit)
// and those read again each minute over REST.
const MarketFeedSchema = z.object({
  source: z.literal('alpaca'),
  state: z.enum(['live', 'connecting', 'offline']),
  problem: z.string().nullable(),
  streamed: z.number(),
  polled: z.number(),
  limit: z.number(),
});
export type MarketFeed = z.infer<typeof MarketFeedSchema>;
// A currency's cash, in that currency, and its value in the base currency (NaN without IBKR's rate): a negative one is
// a margin loan in that currency, charged that currency's rate whatever the total of the currencies says.
type CurrencyCash = { currency: string; amount: number; base: number };
// A fill the engine just read, told to the pages: what it did when known (the entry, the stop or the target of an order).
export type FillEvent = { at: number; symbol: string; currency: Currency; action: 'BUY' | 'SELL'; qty: number; price: number; role: PlanLevel | null };
// An order on a stock, drawn on its chart where it bought or sold: at its first fill, its quantity filled at its
// average price.
export type TradeFill = Pick<FillEvent, 'at' | 'action' | 'qty' | 'price'>;

// The units a price alert may wait for a bar's close in, instead of a touch: the intraday ones a level is read on, and
// the day. Weeks and months are left out: IBKR stamps their bars with their last day.
export const CLOSE_UNITS = ['5m', '15m', '30m', '1h', '2h', '4h', '1D'] as const satisfies readonly Period[];
export const CloseUnit = z.enum(CLOSE_UNITS);
export type CloseUnit = z.infer<typeof CloseUnit>;

// A price alert, waiting for the price to reach it from the side it was set on, then said once with its note: on the
// page and to Hermes. triggeredAt and triggeredPrice: the quote that reached it, or the close.
export type PriceAlert = {
  id: string;
  symbol: string;
  currency: ListingCurrency;
  price: number;
  direction: 'above' | 'below';
  note: string | null;
  // Triggered again at each crossing, the price crossing back, instead of once then gone.
  repeat: boolean;
  // Reached by a bar of this unit closing beyond the price, the regular session's, not by a quote: null for a touch.
  closeUnit: CloseUnit | null;
  createdAt: number;
  triggeredAt: number | null;
  triggeredPrice: number | null;
};

// The month of observation: the limits are measured and kept with each order, none blocks one, the day's lock neither.
export type ObservationWindow = { since: number; until: number };
export const OBSERVATION_DAYS = { default: 30, min: 7, max: 90 } as const;
export const ObservationStart = z.object({ days: z.number().int().min(OBSERVATION_DAYS.min).max(OBSERVATION_DAYS.max) });

// observation: the window in force, null outside one.
// dayRealized: the day's realized as the desk matches the trades (the day's purchases and sales with each other first),
// in the base currency net of fees.
export type Account = BrokerAccount & { tradesToday: number; observation: ObservationWindow | null; dayRealized?: number } & LiveOutage;

// The live account cut off from IBKR. paperAt, simAt: when the demo account opens in its place, and the Simulation in the
// place of that one cut off too; null once it is opening. noSim: why the Simulation did not open, at the last try. On the
// account standing in for the live one, standIn: whether IBKR answers on that one again; paperBack: on the demo one.
const LiveOutageSchema = z.object({
  paperAt: z.number().nullable().optional(),
  simAt: z.number().nullable().optional(),
  noSim: z.string().optional(),
  standIn: z.enum(['cut', 'back']).optional(),
  paperBack: z.boolean().optional(),
});
export type LiveOutage = z.infer<typeof LiveOutageSchema>;

const Measure = z.number().nullable().transform((value) => value ?? Number.NaN);

// The account's other figures as IBKR sends them, in the base currency, NaN until received. The excess liquidity is
// what stands between the account and IBKR's forced liquidation: at zero, IBKR sells positions on its own.
const Balances = z.object({
  cash: Measure,
  buyingPower: Measure,
  availableFunds: Measure,
  excessLiquidity: Measure,
  initMargin: Measure,
  maintMargin: Measure,
  unrealizedPnl: Measure,
  realizedPnl: Measure,
  // The interest accrued since the month began, net of any credit interest: negative when a margin loan is owed. IBKR
  // posts it early the next month.
  accruedCash: Measure,
});
export type AccountBalances = z.infer<typeof Balances>;
export const UNKNOWN_BALANCES: AccountBalances = {
  cash: Number.NaN,
  buyingPower: Number.NaN,
  availableFunds: Number.NaN,
  excessLiquidity: Number.NaN,
  initMargin: Number.NaN,
  maintMargin: Number.NaN,
  unrealizedPnl: Number.NaN,
  realizedPnl: Number.NaN,
  accruedCash: Number.NaN,
};

export const AccountWire = z.object({
  mode: TradingMode,
  simulated: z.boolean().optional(),
  feed: MarketFeedSchema.optional(),
  connected: z.boolean(),
  baseCurrency: ListingCurrencySchema,
  nav: Measure,
  grossPositionValue: Measure,
  dayPnl: Measure,
  openRiskPct: Measure,
  marginCushion: Measure,
  balances: Balances.optional(),
  cashByCurrency: z.array(z.object({ currency: z.string(), amount: z.number(), base: Measure })).optional(),
  fxToBase: z.partialRecord(CurrencySchema, Measure),
  positions: z.array(
    z.object({
      symbol: z.string(),
      currency: CurrencySchema,
      qty: z.number(),
      avgCost: Measure,
      marketPrice: Measure,
      tracked: z.boolean(),
    }),
  ),
  orders: z.array(
    z.object({
      id: z.string(),
      symbol: z.string(),
      action: z.enum(['BUY', 'SELL']),
      role: z.enum(PLAN_LEVELS),
      price: z.number().nullable(),
      orderType: OrderType.optional(),
      currency: CurrencySchema.optional(),
      qty: z.number(),
      ownedByDesk: z.boolean(),
      bracket: z.string().nullable(),
      // Read here or dropped: a field missing from this schema never reaches the page.
      outsideRth: z.boolean().optional(),
      limitPrice: z.number().nullable().optional(),
      tif: Tif.optional(),
      trail: z.object({ unit: TrailUnit, value: z.number() }).optional(),
    }),
  ),
  notices: z.array(z.object({ at: z.number(), message: z.string() })).optional(),
  tradesToday: z.number().int().nonnegative(),
  observation: z.object({ since: z.number(), until: z.number() }).nullable(),
  dayRealized: z.number().optional(),
  ...LiveOutageSchema.shape,
});

export type Limits = Record<LimitKind, number>;
// dayLock: absent, off (the lab's runs, saved before it).
export type LimitConfig = { limits: Limits; nearRatio: number; dayLock?: boolean };
export type CheckState = 'ok' | 'near' | 'breached';
// `limit` is a maximum, or a minimum for the kinds in FLOOR_LIMITS.
export type Check = { kind: LimitKind; measured: number; limit: number; state: CheckState };

export const Ticker = z.string().trim().min(1).max(12);
const Price = z.number({ error: () => 'Invalid price.' }).positive({ error: () => 'A price must be positive.' });
// A trailing stop: it starts at its stop price, then follows the price at this distance as it goes the position's way,
// and never goes back. IBKR's TRAIL, the distance in its auxPrice or its trailingPercent.
export const Trail = z
  .object({ unit: TrailUnit, value: z.number().positive({ error: () => 'A trailing stop’s distance must be positive.' }) })
  .refine((trail) => trail.unit === 'amount' || trail.value < 100, { error: () => 'A trailing stop in % must stay under 100%.' });
export type Trail = z.infer<typeof Trail>;
const text = (tooShort: string, label: string) =>
  z
    .string()
    .trim()
    .min(TEXT_LENGTH.min, { error: () => tooShort })
    .max(TEXT_LENGTH.max, { error: () => t('{label} exceeds {max} characters.', { label, max: TEXT_LENGTH.max }) });

// The hours a chart shows: the exchange's regular session, or with the pre-market and the after-hours.
const CHART_SESSIONS = ['regular', 'extended'] as const;
export const ChartSession = z.enum(CHART_SESSIONS);
export type ChartSession = z.infer<typeof ChartSession>;

// A stock's fundamentals for the chart, quarter by quarter: the trailing twelve months of earnings per share, the P/E,
// free cash flow yield and EV/EBITDA at the quarter's last close, in the statements' currency. `chartPriced`: the chart
// quotes the stock in that currency, so a P/E can follow each bar's close.
export type FundamentalQuarter = {
  period: string;
  epsTtm: number | null;
  // The quarter's figures at its last close, and what prices them any day: the trailing twelve months of free cash flow
  // and EBITDA, the shares, the net debt (amounts in millions, as the statements).
  pe: number | null;
  fcfYieldPct: number | null;
  evEbitda: number | null;
  // The twelve months' revenue against the twelve months a year before, in %: the business growing or shrinking.
  revenueGrowthPct: number | null;
  // The twelve months' EBIT over their revenue, in %: what the business keeps of each sale before financing and tax.
  operatingMarginPct: number | null;
  // The quarter's revenue against the same quarter a year before, and against the quarter just before, in %: the growth
  // as it stands, quicker to turn than the twelve months', and whether it speeds up or slows down.
  quarterGrowthPct: number | null;
  sequentialGrowthPct: number | null;
  // The quarter's gross profit over its revenue, in %: what a sale leaves once made, before research and selling; the
  // first margin to give under a product mix or a price war.
  grossMarginPct: number | null;
  // The twelve months' free cash flow over their revenue, in %; and the rule of 40, that and the twelve months' revenue
  // growth together: 40 and above, a growth company that pays its way.
  fcfMarginPct: number | null;
  ruleOf40: number | null;
  // The twelve months' revenue, and the price paid for it at the quarter's last close: the ratio of a growth stock,
  // whose earnings are too young to price it.
  revenueTtm: number | null;
  ps: number | null;
  fcfTtm: number | null;
  ebitdaTtm: number | null;
  shares: number | null;
  netDebt: number | null;
};
// `closes`: the main listing's daily closes in the statements' currency, to price each day's ratios on a chart quoted
// in another currency.
export type Fundamentals = { currency: string; quarters: FundamentalQuarter[]; closes: { time: number; close: number }[]; chartPriced?: boolean };
export const FundamentalsQuery = z.object({ symbol: Ticker });

// A company as Eulerpool profiles it, with its dated events: earnings reports past (the estimate and the outcome) and
// announced, dividends by ex-date, splits.
export type CompanyEarnings = { date: string; epsActual: number | null; epsEstimate: number | null };
export type CompanyDividend = { exDate: string; payDate: string | null; amount: number };
export type CompanySplit = { date: string; ratio: string };
export type Company = {
  name: string;
  sector: string | null;
  industry: string | null;
  country: string | null;
  employees: number | null;
  website: string | null;
  earnings: CompanyEarnings[];
  dividends: CompanyDividend[];
  splits: CompanySplit[];
};
export const CompanyQuery = z.object({ symbol: Ticker });

// A preference's key: the chart's settings, the layouts.
export const PrefKey = z.string().regex(/^[a-z][a-z-]{0,31}$/, { error: () => 'Invalid preference key.' });
// What the desk tells away from its pages, by kind, and where each kind can go: `phone`, the signed-up devices;
// `webhook`, the trader's channel (monitor/webhook.ts); `mail`. The screen and the journal always have it all.
export const NOTICE_PLACES = {
  fill: ['phone'],
  // The margin cushion, under the name it had while the day loss shared its line.
  account: ['phone', 'webhook', 'mail'],
  dayLoss: ['phone', 'webhook', 'mail'],
  events: ['phone', 'webhook', 'mail'],
  price: ['phone', 'webhook', 'mail'],
  analysis: ['phone', 'webhook'],
  signal: ['phone', 'webhook'],
  weekly: ['phone', 'webhook'],
  note: ['phone', 'webhook'],
  conversation: ['phone'],
} as const satisfies Record<string, readonly ('phone' | 'webhook' | 'mail')[]>;
export type NoticeKind = keyof typeof NOTICE_PLACES;
export type NoticePlace = 'phone' | 'webhook' | 'mail';
export const NOTICE_KINDS = Object.keys(NOTICE_PLACES) as NoticeKind[];
// The day loss is kept beside the lists: a page opened before it had its own line cannot read a list that names it, and
// would write the first choices over the trader's.
const LISTED = NOTICE_KINDS.filter((kind) => kind !== 'dayLoss');
const kindsTo = (place: NoticePlace) => LISTED.filter((kind) => (NOTICE_PLACES[kind] as readonly NoticePlace[]).includes(place));
const Kinds = z.array(z.enum(LISTED));
// The trader's choice (preference `notifications`; the page keeps it, the engine reads it): the kinds each place gets, all
// it can until unticked, but the analyses on the webhook. alertSound: the alerts on screen ring.
const WEBHOOK_AT_FIRST = kindsTo('webhook').filter((kind) => kind !== 'analysis');
export const NotificationPrefs = z.preprocess(
  // Until 24 Dec. 2026 Hermes' Discord bot took the webhook's place: `discord`, the kinds it got; `analysisDiscord`, before
  // them, the only choice there was.
  (stored) => {
    if (!stored || typeof stored !== 'object') return stored;
    const { discord, analysisDiscord, ...kept } = stored as Record<string, unknown>;
    const webhook = discord ?? (analysisDiscord === true ? kindsTo('webhook') : undefined);
    return webhook === undefined ? kept : { webhook, ...kept };
  },
  z
    .object({
      alertSound: z.boolean().default(true),
      phone: Kinds.default(kindsTo('phone')),
      webhook: Kinds.default(WEBHOOK_AT_FIRST),
      mail: Kinds.default(kindsTo('mail')),
      dayLoss: z.array(z.enum(NOTICE_PLACES.dayLoss)).optional(),
    })
    // Never chosen on its own: ticked where the line it shared is.
    .transform((prefs) => ({ ...prefs, dayLoss: prefs.dayLoss ?? NOTICE_PLACES.dayLoss.filter((place) => prefs[place].includes('account')) })),
);
export type NotificationPrefs = z.infer<typeof NotificationPrefs>;
// A browser that takes the desk's notifications, as its push service names it. Only the makers' push services: the
// engine writes to that address.
const PUSH_SERVICE = /^https:\/\/(fcm\.googleapis\.com|jmt17\.google\.com|[a-z0-9-]+\.(push\.apple\.com|push\.services\.mozilla\.com|notify\.windows\.com))\/\S+$/;
const Base64Url = (bytes: number) => z.base64url().refine((value) => Math.floor((value.length * 3) / 4) === bytes);
export const DeviceInput = z.object({
  endpoint: z.string().max(1000).regex(PUSH_SERVICE, { error: () => 'This browser uses an unknown notification service: the desk only accepts Apple’s, Google’s, Mozilla’s and Microsoft’s.' }),
  keys: z.object({ p256dh: Base64Url(65), auth: Base64Url(16) }),
});
export type DeviceInput = z.infer<typeof DeviceInput>;
export type DevicesStatus = { publicKey: string; devices: { id: string; label: string; addedAt: number }[] };
// What the page shows when a notification is touched.
export const NoticeTarget = z.discriminatedUnion('page', [
  z.object({ page: z.literal('now') }),
  z.object({ page: z.enum(['chart', 'trades']), symbol: z.string().optional() }),
  z.object({ page: z.literal('journal'), note: z.object({ kind: z.enum(COACHING_KINDS), symbol: z.string().nullable() }) }),
  z.object({ page: z.literal('hermes'), analysis: z.object({ id: z.string(), symbol: z.string(), period: Period }) }),
]);
export type NoticeTarget = z.infer<typeof NoticeTarget>;
// What Hermes may read of the account through its tools: everything, or, discreet, proportions only (percent of the
// account, R), never an amount nor a quantity.
// discreet: Hermes reads proportions only; voice: Cmd+E opens the spoken conversation on the chart.
// voiceEnd: how the trader's spoken turn ends, by Cmd+E again or at the pause after a sentence.
// draws: what Hermes draws of himself, talking or in an analysis, lands on the chart at once; else it waits for
// "Show on the chart". What the trader asks him to draw always lands.
export const HermesPrefs = z.object({ discreet: z.boolean().default(false), voice: z.boolean().default(true), voiceEnd: z.enum(['key', 'silence']).default('key'), draws: z.boolean().default(true) });
export type HermesPrefs = z.infer<typeof HermesPrefs>;
export type VoiceStatus = { installed: boolean };

export const BarsQuery = z.object({
  symbol: Ticker,
  period: Period,
  to: z.coerce.number().int().positive().optional(),
  session: ChartSession.default('regular'),
});

export const StreamQuery = BarsQuery.omit({ to: true });
// What the page streaming shows, for the engine to keep its quotes live: the chart's stock, the list open.
export const StreamShown = z.object({ symbol: Ticker.optional(), list: z.string().min(1).max(64).optional() });

export const SymbolQuery = z.object({ q: z.string().trim().min(1).max(40) });

// IBKR's market scanner as the desk offers it: a few scans, on the markets it trades.
export const SCAN_CODES = ['TOP_PERC_GAIN', 'TOP_PERC_LOSE', 'MOST_ACTIVE', 'HOT_BY_VOLUME', 'HIGH_VS_52W_HL', 'LOW_VS_52W_HL'] as const;
export const SCAN_MARKETS = ['US', 'PARIS', 'XETRA', 'HK'] as const;
export type ScanCode = (typeof SCAN_CODES)[number];
export type ScanMarket = (typeof SCAN_MARKETS)[number];
export const ScanQuery = z.object({ scan: z.enum(SCAN_CODES), market: z.enum(SCAN_MARKETS) });
// A listing the scan found, ranked from 1, as a list adds it.
export type ScanRow = SymbolMatch & { rank: number };
export const ScanFollow = z.object({ symbol: Ticker });

export const FollowRequest = z.object({
  symbol: Ticker,
  currency: ListingCurrencySchema,
  exchange: z.string().trim().min(1).max(20),
});
export type FollowRequest = z.infer<typeof FollowRequest>;

// Accounts read from their brokers' statements apart from the IBKR account, nothing mixed: the PEA at Fortuneo, the
// account at DeGiro.
const STATEMENT_BROKERS = ['fortuneo', 'degiro'] as const;
export type StatementBroker = (typeof STATEMENT_BROKERS)[number];
export const StatementBrokerParam = z.enum(STATEMENT_BROKERS, { error: () => 'Unknown broker.' });
export const FORTUNEO_FILE_MAX = 4_000_000;
export const FortuneoFileInput = z.object({ name: z.string().trim().min(1).max(200), content: z.string().min(1).max(FORTUNEO_FILE_MAX, { error: () => 'Statement too large.' }) });
// kind: what the file holds, stock operations, the cash account, or both (the desk's own export).
export type FortuneoFile = { id: string; name: string; importedAt: number; kind: 'titres' | 'cash' | 'standard' | 'unknown'; rows: number; from: string | null; to: string | null };
// A sale, matched with the shares bought first; cost and proceeds net of fees.
export type FortuneoTrade = { symbol: string; openedOn: string; closedOn: string; qty: number; cost: number; proceeds: number; pnl: number };
export type FortuneoPosition = { symbol: string; qty: number; avgCost: number; cost: number; since: string };
// A calendar year: the positions at cost at its start and end, what came in and out, what the sales and the dividends
// made, the fees paid (brokerage and transaction tax, already inside the cost of the shares and the sales' result);
// `simple`, the net result over the capital engaged (the positions at the start, plus the deposits).
export type FortuneoYear = { year: number; start: number; end: number; deposits: number; withdrawals: number; realized: number; dividends: number; fees: number; net: number; simple: number | null };
export type FortuneoStats = { trades: number; wins: number; winRate: number | null; profitFactor: number | null; averageWin: number | null; averageLoss: number | null; best: number | null; worst: number | null; averageDays: number | null };
export type FortuneoReport = {
  currency: 'EUR';
  files: FortuneoFile[];
  from: string | null;
  to: string | null;
  operations: number;
  // The cash: deposits and withdrawals, less what the stock operations took, plus what they brought; null without a
  // cash statement.
  cash: number | null;
  invested: number;
  // net: what the sales and the dividends made, fees deducted; the positions still held not counted.
  totals: { deposits: number; withdrawals: number; realized: number; dividends: number; fees: number; net: number };
  years: FortuneoYear[];
  positions: FortuneoPosition[];
  trades: FortuneoTrade[];
  stats: FortuneoStats;
  warnings: string[];
};
export type FortuneoImport = { added: boolean; report: FortuneoReport };

// An alert posed or changed: its price, and the last one the chart shows, which tells the side the price must reach it
// from; a change may set its note too, an empty one taking it off. closeUnit: null for a touch, left out to keep it.
export const PRICE_ALERT_NOTE_MAX = 200;
const AlertPrices = { price: z.number().positive(), lastPrice: z.number().positive(), closeUnit: CloseUnit.nullable().optional() };
export const PriceAlertInput = z.object({ symbol: Ticker, ...AlertPrices });
export const PriceAlertChange = z.object({
  ...AlertPrices,
  note: z
    .string()
    .trim()
    .max(PRICE_ALERT_NOTE_MAX, { error: () => t('Message: {max} characters at most.', { max: PRICE_ALERT_NOTE_MAX }) })
    .transform((text) => text || null)
    .optional(),
  repeat: z.boolean().optional(),
});

// A watchlist's name or a section's title.
export const NAME_LENGTH = 40;
export const WatchlistName = z.object({
  name: z.string().trim().min(1, { error: () => 'Give the watchlist a name.' }).max(NAME_LENGTH, { error: () => t('Name too long: {max} characters at most.', { max: NAME_LENGTH }) }),
});
export const WatchlistOrder = z.object({ rows: z.array(z.string().trim().min(1).max(60)).max(600) });
export const SectionTitle = z.object({
  title: z.string().trim().min(1, { error: () => 'Give the section a title.' }).max(NAME_LENGTH, { error: () => t('Title too long: {max} characters at most.', { max: NAME_LENGTH }) }),
});

// The most points a drawing holds: an Elliott impulse or triangle, its origin and five turns.
const MAX_DRAWING_POINTS = 6;

export const DrawingsQuery = z.object({ symbol: Ticker });

// A stock's drawings saved under a name, as the tree lists them; the drawings themselves stay in the engine.
export const DrawingSet = z.object({ id: z.uuid(), name: z.string(), symbol: Ticker, count: z.number().int(), lastPrice: z.number().nullable(), savedAt: z.number() });
export type DrawingSet = z.infer<typeof DrawingSet>;
export const DrawingSetInput = z.object({
  name: z.string().trim().min(1, { error: () => 'Give the drawing set a name.' }).max(NAME_LENGTH, { error: () => t('Name too long: {max} characters at most.', { max: NAME_LENGTH }) }),
  symbol: Ticker,
  // The stock's last price as the set is saved: applied on another stock, the prices are scaled from it.
  lastPrice: z.number().positive().nullable(),
});
export type DrawingSetInput = z.infer<typeof DrawingSetInput>;
// The set drawn again on a stock, its prices multiplied by `scale` (1: as they were).
export const DrawingSetApply = z.object({ symbol: Ticker, scale: z.number().positive() });
export type DrawingSetApply = z.infer<typeof DrawingSetApply>;

export const OrderMerge = z.object({ into: z.string().min(1) });

// A working order moved to a price, or cut to a quantity (a stop or a target for part of the position).
// A desk order changed at the broker: its price, or its quantity.
export const OrderChange = z.object({ price: Price }).or(z.object({ qty: Qty }));

const LimitReason = text('Write why you change this limit.', 'The reason');
export const LimitChange = z.discriminatedUnion('kind', [
  z
    .object({
      kind: LimitKind,
      value: z.number({ error: () => 'Invalid value.' }).positive({ error: () => 'A limit must be positive.' }),
      reason: LimitReason,
    })
    .refine((change) => change.kind !== 'TRADES_PER_DAY' || Number.isInteger(change.value), {
      error: () => 'The number of trades must be a whole number.',
    })
    // A position alone can be worth more than the equity, bought on margin.
    .refine((change) => change.kind === 'TRADES_PER_DAY' || change.kind === 'POSITION_PCT' || change.value <= 100, {
      error: () => 'This limit cannot go past 100%.',
    }),
  z.object({ kind: z.literal(DAY_LOCK), value: z.union([z.literal(0), z.literal(1)]), reason: LimitReason }),
]);
export type LimitChange = z.infer<typeof LimitChange>;
export type LimitChangeRecord = LimitChange & { at: number };

// Elliott's degrees, from the largest to the smallest: a wave's degree names its turns.
export const ELLIOTT_DEGREES = ['grandSupercycle', 'supercycle', 'cycle', 'primary', 'intermediate', 'minor', 'minute', 'minuette', 'subminuette'] as const;
const COLOR_LENGTH = 32;
// An Elliott wave's own look, as TradingView sets it per drawing: its degree, its colour (a theme colour's name or a
// hex), its line's width, and its path shown or only its turns' names.
export const ElliottStyle = z.object({
  degree: z.enum(ELLIOTT_DEGREES),
  color: z.string().min(1).max(COLOR_LENGTH),
  width: z.number().min(0.5).max(4),
  line: z.boolean(),
});
export type ElliottStyle = z.infer<typeof ElliottStyle>;
// How far a drawing's lines run: between its points, or on to an edge of the chart.
export const DRAWING_EXTENDS = ['none', 'right', 'left', 'both'] as const;
// A text written on a drawing, placed along it or in it.
const DRAWING_TEXT_MAX = 500;
export const TEXT_ALIGNS = ['left', 'center', 'right'] as const;
const TEXT_BASELINES = ['top', 'middle', 'bottom'] as const;
const TEXT_POSITIONS = ['above', 'below'] as const;
// A rectangle's own look, as TradingView sets it per drawing: prolonged to the left, the right, or both, and a text in
// it, placed at its left, centre or right, top, middle or bottom (absent before the text could be written).
export const RectStyle = z.object({
  extend: z.enum(DRAWING_EXTENDS),
  text: z.string().max(DRAWING_TEXT_MAX).default(''),
  textAlign: z.enum(TEXT_ALIGNS).default('center'),
  textBaseline: z.enum(TEXT_BASELINES).default('middle'),
});
export type RectStyle = z.infer<typeof RectStyle>;
// A line's text, as TradingView writes it: at its start, its middle or its end, above or below it.
export const LineStyle = z.object({
  text: z.string().max(DRAWING_TEXT_MAX),
  textAlign: z.enum(TEXT_ALIGNS),
  textPosition: z.enum(TEXT_POSITIONS),
});
export type LineStyle = z.infer<typeof LineStyle>;
// An anchored VWAP's bands: one and two standard deviations of the price around it, each shown or not.
export const VwapStyle = z.object({ bands: z.array(z.union([z.literal(1), z.literal(2)])).max(2) });
export type VwapStyle = z.infer<typeof VwapStyle>;

export const Drawing = z.object({
  id: z.uuid(),
  symbol: Ticker,
  tool: z.enum(DRAWING_TOOLS),
  points: z
    .array(z.object({ timestamp: z.number().int().positive(), value: z.number().refine(Number.isFinite) }))
    .min(1)
    .max(MAX_DRAWING_POINTS),
  text: z.string().max(TEXT_LENGTH.max).nullable(),
  // An Elliott wave's, a rectangle's, a line's or an anchored VWAP's look; absent on the other tools, and on those drawn
  // before it was settable.
  style: z.union([ElliottStyle, RectStyle, LineStyle, VwapStyle]).optional(),
  // The pane it is drawn on, when not the price's: an indicator's (pane_rsi). Absent on those drawn before it was kept.
  pane: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/).optional(),
  // The object tree's: a name of the trader's own, hidden or locked by them; absent means none, shown, free.
  name: z.string().trim().max(NAME_LENGTH).optional(),
  hidden: z.boolean().optional(),
  locked: z.boolean().optional(),
  // Its line dashed or dotted, as the trader set it; absent is a plain line.
  dash: z.enum(['dashed', 'dotted']).optional(),
  // The drawing set it was applied from, when it was: the next set applied on the stock takes these away.
  set: z.string().optional(),
  // Hermes made it of himself, and it waits for the trader to show it: the engine's word.
  waiting: z.boolean().optional(),
});
export type Drawing = z.infer<typeof Drawing>;
// A drawing's line: plain, dashed, dotted.
export const DRAWING_DASHES = ['solid', 'dashed', 'dotted'] as const;
export type DrawingDash = (typeof DRAWING_DASHES)[number];
export type DrawingTool = Drawing['tool'];

// The ticket asks no thesis any more: a decision of the desk is the order itself, its stop and target, and the setup
// picked if one was. The ones written before keep their thesis and invalidation.
const Decision = z.object({
  thesis: text('Write why you take this trade.', 'The thesis').optional(),
  invalidation: text('Write what would invalidate the idea.', 'The invalidation').optional(),
  // A setup of the trader's list (shared/journal-tags.ts), by id.
  setup: TagId.optional(),
});
type Decision = z.infer<typeof Decision>;

export const OrderRequest = z.object({
  // Absent on the brackets the page sent before the orders alone existed.
  kind: z.literal('bracket').default('bracket'),
  clientOrderId: z.uuid(),
  // The account the order was prepared on: the engine refuses it on any other, a resend after a switch included.
  mode: z.enum(ACCOUNT_CHOICES),
  symbol: Ticker,
  side: Side,
  orderType: OrderType,
  entry: Price,
  stop: Price,
  target: Price,
  qty: Qty,
  decision: Decision.default({}),
  // The limits past which it went: warnings only, kept with the order.
  acknowledgedBreaches: z.array(LimitKind).default([]),
  // Eligible outside regular hours at IBKR (pre-market, after-hours): the limit and the stops; never an order at the market.
  outsideRth: z.boolean().default(false),
  // How long the entry works: the day when absent, or until it fills or is cancelled. Its stop and target always stay
  // until cancelled: a position's protection never lapses at the close. Absent, not defaulted: an order sent before it
  // existed resends as the same order.
  tif: Tif.optional(),
  // The stop as a trailing stop, from the stop price on: the risk is measured there, where it starts.
  trail: Trail.optional(),
}).refine((order) => order.orderType !== 'MKT' || order.tif !== 'GTC', { error: () => MARKET_DAY_RULE });
export type OrderRequest = z.input<typeof OrderRequest>;
export type ParsedOrderRequest = z.output<typeof OrderRequest>;

// An order alone, outside any plan: a stop or a target added to a position afterwards, an exit, an entry. It carries
// no decision and no limit checks; a stop or a limit kept until cancelled, or at the market for the day.
export const SimpleOrderRequest = z.object({
  kind: z.literal('simple'),
  clientOrderId: z.uuid(),
  mode: z.enum(ACCOUNT_CHOICES),
  symbol: Ticker,
  action: z.enum(['BUY', 'SELL']),
  orderType: OrderType,
  // None at the market.
  price: Price.nullable(),
  // Whole shares; a cryptocurrency in fractions (IBKR takes 1e-8 of a coin).
  qty: z.number().positive({ error: () => 'A quantity is needed.' }),
  // A cryptocurrency bought at the market is bought for an amount in its currency, as IBKR wants it; the quantity is
  // then what the amount is worth at the last price, for the page.
  cashQty: z.number().positive().nullable().default(null),
  // Ticked on an order that opens a position: its stop and its target, each on its own, attached as IBKR's bracket legs.
  stop: Price.nullable().default(null),
  target: Price.nullable().default(null),
  // Eligible outside regular hours at IBKR (pre-market, after-hours): a limit or a stop, and the legs; never at the market.
  outsideRth: z.boolean().default(false),
  // A stop limit's limit: the price the order placed at the stop's trigger may fill at or better. Null on the other types.
  limitPrice: Price.nullable().default(null),
  // How long an entry works, a stop or a limit: until cancelled when absent, or the day. An exit, and the legs, stay
  // until cancelled whatever it says: a position's protection never lapses at the close.
  tif: Tif.optional(),
  // A stop as a trailing stop, from its price on.
  trail: Trail.optional(),
})
  .refine((order) => (order.orderType === 'MKT') === (order.price === null), { error: () => MARKET_PRICE_RULE })
  .refine((order) => order.orderType !== 'MKT' || order.tif !== 'GTC', { error: () => MARKET_DAY_RULE })
  .refine((order) => order.trail === undefined || order.orderType === 'STP', { error: () => 'Only a stop can trail.' })
  .refine((order) => (order.orderType === 'STPLMT') === (order.limitPrice !== null), { error: () => 'A stop limit has a limit, the other orders have none.' })
  .refine((order) => order.orderType !== 'STPLMT' || order.price === null || order.limitPrice === null || (order.action === 'SELL' ? order.limitPrice <= order.price : order.limitPrice >= order.price), {
    error: () => 'A stop limit’s limit goes below the stop for a sale, above it for a purchase.',
  })
  .refine((order) => isCryptoSymbol(order.symbol) || Number.isInteger(order.qty), { error: () => 'At least one share is needed.' });
export type SimpleOrderRequest = z.infer<typeof SimpleOrderRequest>;

// What the orders route takes: told apart by `kind`, a bracket when none is given.
export const AnyOrderRequest = z.union([SimpleOrderRequest, OrderRequest]);

export type TradeDecision = Decision & {
  stop: number | null;
  target: number | null;
};

export type TradeSummary = {
  // Its first recorded fill (the first one after, for a position opened before the fills were recorded): stable for as
  // long as the fills are kept.
  id: string;
  symbol: string;
  currency: Currency;
  side: Side;
  openedAt: number;
  closedAt: number | null;
  // The largest size held; an open trade's, the size held now (the broker's position).
  qty: number;
  // Average prices in the stock's currency; no entry for a position opened before the fills were recorded.
  entryPrice: number | null;
  exitPrice: number | null;
  // Base currency, net of commissions, once the trade is closed.
  pnl: number | null;
  commissions: number;
  // Result over the risk to the planned stop, for a trade whose decision names one.
  r: number | null;
  decision: TradeDecision | null;
  review: TradeReview | null;
  // Its setup: the decision's, else the one the trader set afterwards (a trade placed elsewhere, or sent without one).
  setup: string | null;
  // The mistakes the trader tagged on it once closed.
  mistakes: string[];
  // A trade of the desk's own test suites on the paper account: judged and counted as any other, shown as a test.
  test?: true;
};

// Closed, decided, and with a known entry (a position opened before the fills were recorded has none): what Hermes
// judges. The one rule for the review requests, the MCP tools and the Trades view.
export const awaitsReview = (trade: TradeSummary) =>
  trade.closedAt !== null && trade.decision !== null && trade.entryPrice !== null && trade.review === null;

export type ReviewVerdict = (typeof REVIEW_VERDICTS)[number];
// brokenRules: ids of the adopted rules the trade broke, as Hermes found; mistakes: those he saw, from the trader's list,
// proposed only: the trader's own tags are what count.
export type TradeReview = { verdict: ReviewVerdict; reasons: string; reviewedAt: number; brokenRules: string[]; mistakes: string[] };
export const TradeReviewInput = z.object({
  verdict: z.enum(REVIEW_VERDICTS),
  reasons: z.string().trim().min(TEXT_LENGTH.min).max(TEXT_LENGTH.max),
});

// The trader's tags on a trade, each sent only when it changes: the setup of one whose decision names none, the mistakes
// of a closed one.
export const TradeTagsInput = z.object({ setup: TagId.nullable().optional(), mistakes: z.array(TagId).max(MAX_TAGS).optional() });

// A rule of process. judged and broken count the verdicts since its adoption, and how many found it broken.
const RULE_STATUSES = ['proposed', 'adopted', 'rejected', 'retired'] as const;
export type RuleStatus = (typeof RULE_STATUSES)[number];
export type TradingRule = {
  id: string;
  text: string;
  reason: string | null;
  author: 'hermes' | 'trader';
  status: RuleStatus;
  proposedAt: number;
  decidedAt: number | null;
  judged: number;
  broken: number;
};
export const RULE_LENGTH = { min: 3, max: 200 };
const RuleText = z.string().trim().min(RULE_LENGTH.min, { error: () => 'Rule too short.' }).max(RULE_LENGTH.max, { error: () => t('Rule too long: {max} characters at most.', { max: RULE_LENGTH.max }) });
export const RuleInput = z.object({ text: RuleText });
export const RuleProposal = z.object({ text: RuleText, reason: z.string().trim().min(3).max(600) });
// Proposed: adopted or rejected. Adopted: retired.
export const RuleDecision = z.object({ status: z.enum(['adopted', 'rejected', 'retired']) });
export type RuleDecision = z.infer<typeof RuleDecision>;

export type CoachingKind = (typeof COACHING_KINDS)[number];
// `symbol`: the stock the note is about, when it is about one (a conversation at the desk on a chart, a stock of the dossier).
export type CoachingNote = { id: number; kind: CoachingKind; body: string; writtenAt: number; symbol: string | null };
export const CoachingNoteInput = z.object({
  kind: z.enum(COACHING_KINDS),
  body: z.string().trim().min(TEXT_LENGTH.min).max(COACHING_LENGTH_MAX),
  symbol: Ticker.transform((symbol) => symbol.toUpperCase()).optional(),
});
// How far the trader has read the journal, the same from every browser: the newest note seen (its id, 0 before any), and
// how many were written after it.
export const JournalSeen = z.object({ seen: z.number().int().nonnegative() });
export type JournalRead = { seen: number; unread: number };

// The MCP listener Hermes connects to, and Hermes' three webhook routes: the trades to classify, the chart analyses, the
// lab's turns.
export type McpStatus = { state: 'off' | 'listening' | 'error'; error: string | null; lastCallAt: number | null };
export type HermesRoute = { enabled: boolean; url: string | null; secretSet: boolean };
// Switching the account the desk trades: the live one asks for an explicit yes. stay: the account standing in for the live
// one cut off is kept for good.
export const AccountSwitch = z.object({ mode: z.enum(ACCOUNT_CHOICES), confirmLive: z.boolean().optional(), stay: z.boolean().optional() });
// One opening of the live account's login window, named by its page.
export const LoginWindow = z.object({ window: z.string().regex(/^[\w.-]{1,64}$/) });
// What the live gateway's window waits for: the username and password (login), or the second factor (code), a code to type
// or an approval in IBKR Mobile, the window being the same. Nothing to type while IBKR checks a login (checking), while a
// message covers the login window (message), once IBKR took the login (in), after a second factor it refused, until the
// gateway has restarted by itself (refused), as the gateway starts with nobody logged in (starting) and as it restarts
// from a session (restarting). Null: not known. `mark` changes with everything that happens in the window.
export type LoginState = { step: 'login' | 'code' | 'checking' | 'message' | 'in' | 'refused' | 'starting' | 'restarting' | null; mark: string };
// The account a desk is on, as the trader picks it.
export const accountChoice = (account: Pick<BrokerAccount, 'mode' | 'simulated'>): AccountChoice => (account.simulated ? 'sim' : account.mode);
export type AccountSwitch = z.infer<typeof AccountSwitch>;

// Whether the desk asks for its password, and whether this browser holds a session.
// mode: the account the desk trades, told to a browser with a session only; null while none is open (no IBKR gateway
// answering, no Alpaca keys for the Simulation).
// switching: the account being opened, which the page waits on after a switch; failure: why the last one picked did not.
// setup: on a desk without its account yet, whether the browser may create it and until when (null: no window).
// name once signed in: the trader's first name.
export type SessionState = {
  required: boolean;
  authenticated: boolean;
  // A desk without its account yet: the page creates it.
  setup?: boolean;
  name?: string | null;
  mode?: AccountChoice | null;
  switching?: AccountChoice | null;
  failure?: string | null;
  // The desk's zone (TZ or the machine's): its days and hours, which the page counts in too.
  timeZone?: string;
  // Alpaca's keys set: the Simulation can open.
  alpacaKeys?: boolean;
};
export const LoginRequest = z.object({ password: z.string().min(1).max(200) });
// The desk's account created from the browser: a first name, and a password long enough not to be guessed.
export const SetupRequest = z.object({
  name: z.string().trim().min(1, { error: () => 'Your first name?' }).max(40, { error: () => 'A first name of 40 characters at most.' }),
  password: z.string().min(8, { error: () => 'At least 8 characters.' }).max(200),
});
// The same account corrected once signed in: its name, and its password for who knows the current one.
export const DeskAccountChange = SetupRequest.partial({ password: true }).extend({ current: z.string().max(200).optional() });
export type DeskAccountChange = z.infer<typeof DeskAccountChange>;

// IBKR's Flex Web Service, which gives the account's value day by day. The token never travels back to the browser.
// since: the first day of the account's history kept, null while none.
export type FlexStatus = { configured: boolean; queryId: string | null; lastSync: number | null; error: string | null; since: string | null };
export const FlexChange = z.object({
  queryId: z.string().trim().regex(/^\d{3,12}$/, { error: () => 'The Flex query id is a number.' }),
  // Absent: the stored token is kept.
  token: z.string().trim().regex(/^[A-Za-z0-9]{10,64}$/, { error: () => 'The Flex token is a string of digits and letters.' }).optional(),
});
export type FlexChange = z.infer<typeof FlexChange>;
// flows: deposits less withdrawals that day; other: what else moved the cash that day besides the trades, interest on
// the margin loan, dividends, the broker's fees; both in the base currency.
export type AccountDay = { day: string; nav: number; flows: number; other: number };
export type AccountHistory = { days: AccountDay[]; flex: FlexStatus };

export type HermesSettings = {
  mcp: { enabled: boolean; host: string; port: number; tokenSet: boolean; status: McpStatus };
  reviews: HermesRoute;
  analyses: HermesRoute;
  trader: HermesRoute;
};
const ALL_INTERFACES = '0.0.0.0';
// This machine as Hermes sees it from its Docker network, flight-desk (hermes/docker-compose.yml): where the MCP connection
// listens for it.
export const DOCKER_HOST_IP = '172.30.0.1';
const RouteChange = z.object({
  enabled: z.boolean(),
  url: z.url({ error: () => 'Invalid webhook address.' }).nullable(),
  // Left out to keep the stored one.
  secret: z.string().trim().min(16, { error: () => 'The webhook secret is at least 16 characters.' }).optional(),
});
export type RouteChange = z.infer<typeof RouteChange>;
export const HermesSettingsChange = z.object({
  mcpEnabled: z.boolean(),
  mcpHost: z
    .string()
    .trim()
    .refine((host) => z.ipv4().safeParse(host).success || host === 'localhost', { error: () => t('An IPv4 address is expected, for example {ip}.', { ip: DOCKER_HOST_IP }) })
    .refine((host) => host !== ALL_INTERFACES, { error: () => 'Pick a specific address: 0.0.0.0 would open the desk to the whole network.' }),
  mcpPort: z.number({ error: () => 'Invalid port.' }).int().min(1024, { error: () => 'Port between 1024 and 65535.' }).max(65_535, { error: () => 'Port between 1024 and 65535.' }),
  reviews: RouteChange,
  // Added later: a page from before it sends none, and the stored route stays as it is.
  analyses: RouteChange.optional(),
  // The lab's trader route, added later again.
  trader: RouteChange.optional(),
});
export type HermesSettingsChange = z.infer<typeof HermesSettingsChange>;

// Hermes' chart analyses: the trader asks about a stock on a unit of time, with a question or none; Hermes reads the
// desk through its tools (bars, every indicator, the drawings, the company) and writes back its analysis, a bias and
// drawings on the chart.
// The one rule of an order's price, told the same way everywhere.
export const MARKET_PRICE_RULE = 'A market order has no price; a stop or a limit has one.';
const MARKET_DAY_RULE = 'A market order is valid for the day only.';
export const ANALYSIS_BIASES = ['haussier', 'baissier', 'neutre'] as const;
export type AnalysisBias = (typeof ANALYSIS_BIASES)[number];
export const QUESTION_MAX = 2000;
export const ANALYSIS_LENGTH_MAX = 20_000;
// Every indicator of the chart's catalog at once, one each (its test holds the catalog under it): a screen with all of
// them shown is read, never refused.
export const ANALYSIS_INDICATORS_MAX = 48;
// Standard: the chart as the trader sees it (its indicators, drawings, unit and range) is the whole brief. Elliott:
// the Elliott Wave template's indicators, the counting protocol on two units and two scales, the two scenarios.
// standard and elliott: the full, framed analyses the two buttons launch; chat: a message typed in the conversation,
// answered in a few plain lines, no fixed shape.
const ANALYSIS_KINDS = ['standard', 'elliott', 'fundamental', 'chat'] as const;
export type AnalysisKind = (typeof ANALYSIS_KINDS)[number];
export const AnalysisRequest = z.object({
  symbol: Ticker,
  period: Period,
  kind: z.enum(ANALYSIS_KINDS).default('standard'),
  question: z.string().trim().max(QUESTION_MAX).default(''),
  // The indicators on the trader's chart, with their settings: what Hermes reads first.
  indicators: z
    .array(
      z.object({
        // The chart's names: letters, a digit after the first (R40, the rule of 40).
        name: z.string().regex(/^[A-Z][A-Z0-9]{1,9}$/),
        params: z.array(z.number().finite()).max(10),
        // What a comparative strength (RS) is read against.
        benchmark: z.string().min(1).max(20).optional(),
      }),
    )
    .max(ANALYSIS_INDICATORS_MAX)
    .default([]),
  // The bars on screen when asked, first to last: what the trader is looking at.
  visible: z.object({ from: z.number().int().positive(), to: z.number().int().positive() }).nullable().default(null),
  // The hours the chart shows, as its RTH / ETH toggle: Hermes reads the bars, indicators and swings in them.
  session: ChartSession.default('regular'),
});
export type AnalysisRequest = z.infer<typeof AnalysisRequest>;
export type AnalysisIndicator = AnalysisRequest['indicators'][number];
// A page of the desk, by the id it gives itself: what Hermes does on the desk as he answers it reaches that page alone.
export const PageId = z.string().min(8).max(64);
// What the trader sees on the chart, as the page sends it with each spoken sentence: the stock, its unit, its hours, the
// bars in view, the indicators shown with their settings, and the analysis whose drawings are on it (null: none).
export const ChartView = AnalysisRequest.pick({ symbol: true, period: true, session: true, visible: true, indicators: true }).extend({ shownAnalysis: z.string().max(64).nullable().default(null) });
export type ChartView = z.infer<typeof ChartView>;
// The trade an analysis proposes, in the stock's currency, on the side of its bias: the page makes the ticket's plan
// of it, its invalidation the decision's.
const INVALIDATION_MAX = 500;
export const AnalysisPlan = z.object({ entry: Price, stop: Price, target: Price, invalidation: z.string().trim().max(INVALIDATION_MAX).default('') });
export type AnalysisPlan = z.infer<typeof AnalysisPlan>;
// Which of a plan's target or stop the price touched first within twenty sessions.
export type PlanHit = 'target' | 'stop' | 'neither';
// The stock's closes on the analysis' day and after it, and the plan's first level touched: null until they come.
export type AnalysisOutcome = {
  closeAt: number | null;
  close5: number | null;
  close20: number | null;
  planHit: PlanHit | null;
};
export type ChartAnalysis = AnalysisRequest & {
  id: string;
  // Failed: given up by the engine after a while without an answer, the reason in `answer`.
  status: 'pending' | 'done' | 'failed';
  answer: string | null;
  bias: AnalysisBias | null;
  // The indicators Hermes chose to read the chart by, with their settings: the trader shows them in one click.
  chosenIndicators: AnalysisIndicator[];
  // The drawings Hermes left on the chart with it: deleting the analysis takes them off.
  drawingIds: string[];
  // The trade it proposes, when its reading gives one.
  plan: AnalysisPlan | null;
  // What the price did after it (shared/analysis-record.ts): the close of its day, five and twenty sessions later, the
  // market's over the same sessions, its plan's first level touched.
  outcome: AnalysisOutcome;
  requestedAt: number;
  answeredAt: number | null;
};
// The points each drawing tool takes, as the chart draws it: a drawing written without the page holds as many.
export const DRAWING_POINTS: Record<DrawingTool, number> = {
  segment: 2,
  rayLine: 2,
  straightLine: 2,
  arrow: 2,
  horizontalStraightLine: 1,
  horizontalRayLine: 1,
  horizontalSegment: 2,
  verticalStraightLine: 1,
  priceLine: 1,
  parallelStraightLine: 3,
  priceChannelLine: 3,
  pitchfork: 3,
  schiffPitchfork: 3,
  modifiedSchiffPitchfork: 3,
  regressionChannel: 2,
  fibonacciLine: 2,
  fibRetracement: 2,
  fibExtension: 3,
  rect: 2,
  priceRange: 2,
  simpleAnnotation: 1,
  simpleTag: 1,
  anchoredVwap: 1,
  elliottImpulse: 6,
  elliottCorrection: 4,
  elliottTriangle: 6,
  elliottCombo: 4,
  elliottTripleCombo: 6,
};

export type OrderPlaced = { brokerOrderId: string; checks: Check[]; replayed: boolean; journalWarning?: string };
export type ApiErrorBody = {
  error: string;
  // The order is known not to be at the broker (refused for good): no resend can place it, the page lets it go.
  notPlaced?: boolean;
  // The live account asked for while its gateway waits for the IBKR login.
  needsLogin?: boolean;
  // The page shows an account the desk is no longer on: it loads again, and says this once back.
  accountMoved?: boolean;
};

export const firstIssueMessage = (error: z.ZodError, fallback: string) => error.issues[0]?.message ?? fallback;
// The same with the field it is about ("points.0.price: Invalid input"), for Hermes: a refusal he can correct.
export const firstIssueWithPath = (error: z.ZodError, fallback: string) => {
  const issue = error.issues[0];
  if (!issue) return fallback;
  return issue.path.length ? `${issue.path.join('.')}: ${issue.message}` : issue.message;
};

// What a window of observation shows of the trader's habits, from what the desk keeps: the limits each order broke,
// the risk taken per trade, the stops moved or taken off, the trades' results and the decisions written or not.
export type ObservationBreach = { kind: LimitKind; orders: number; worst: number; limit: number };
export type ObservationReport = {
  window: ObservationWindow;
  // Whole days gone by and in all, the current one counted.
  day: number;
  days: number;
  orders: number;
  ordersBreaching: number;
  breaches: ObservationBreach[];
  // % of the capital at risk to the stop, over the orders sent.
  riskPerTrade: { average: number | null; max: number | null };
  // Orders sent on the busiest day.
  busiestDay: number;
  stopMoves: number;
  stopCancels: number;
  trades: { closed: number; wins: number; losses: number; pnl: number; averageR: number | null; worstR: number | null };
  // Trades opened in the window without a decision.
  undecided: number;
  // The limits changed within the window, with their reasons: one raised after a loss says something.
  limitChanges: LimitChangeRecord[];
};
export type ObservationState = { active: ObservationWindow | null; last: ObservationWindow | null; report: ObservationReport | null };

// Benzinga's headlines through Alpaca, for the news tab: the section of each, the latest kept, and the stream's state
// (off without Alpaca keys). `problem` tells why the stream is down when Alpaca said so.
const NEWS_CATEGORIES = ['macro', 'markets', 'movers', 'analyst', 'crypto', 'other'] as const;
export type NewsCategory = (typeof NEWS_CATEGORIES)[number];
export type NewsItem = { id: number; headline: string; summary: string; url: string; symbols: string[]; createdAt: string; category: NewsCategory };
export type NewsFeedState = { state: 'off' | 'offline' | 'live'; problem: string | null; items: NewsItem[] };
// The optional data sources, as the page shows them: set or not, from .env (not changed from the page) or the page,
// and the news stream's state. The keys themselves never travel back to the browser.
export type DataSourcesStatus = {
  news: { configured: boolean; state: NewsFeedState['state']; problem: string | null };
  fundamentals: { configured: boolean };
};
const DataKey = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9_-]{10,128}$/, { error: () => 'A key is a run of letters and digits, with no space.' });
// A source's keys given (a key, or Alpaca's pair), or taken off (null); absent, left as they are.
export const DataKeysChange = z.object({
  alpaca: z.object({ key: DataKey, secret: DataKey }).nullable().optional(),
  eulerpool: DataKey.nullable().optional(),
});
export type DataKeysChange = z.infer<typeof DataKeysChange>;

// The desk run whole by Docker Compose: the credentials the gateways and Hermes take from the page, never sent back to
// the browser. The state says what is set; Hermes' credentials apply in a minute or two (its setup run again, then
// Hermes restarted).
export type StackStatus = {
  // state: the login just given, followed until IBKR takes it or refuses it (it is then taken off).
  ibkr: { configured: boolean; login: string | null; state: 'ready' | 'applying' | 'failed'; error: string | null };
  // otherModel: what Hermes runs on when it was set by hand to something else than Claude (docs/HERMES.md); null on Claude.
  hermes: { configured: boolean; otherModel: string | null; state: 'ready' | 'applying' | 'failed'; error: string | null };
};
// Kept as typed: a password's spaces are its own.
const OneLine = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .regex(/^[^\r\n]+$/, { error: () => 'On a single line.' });
// The SMTP account the alerts are mailed with, given in the page (Settings › Notifications): the trader's own mailbox,
// or a provider's. The password is never sent back; the rest is shown.
const Hostname = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/, { error: () => 'The SMTP server: a name such as smtp.example.com.' });
export const MailSettingsChange = z.object({
  host: Hostname,
  port: z.coerce.number({ error: () => 'The port: a number, 587 or 465 most often.' }).int().min(1).max(65_535),
  user: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .regex(/^[^\r\n]+$/, { error: () => 'On a single line.' }),
  password: OneLine(200),
  from: z.email({ error: () => 'The sender: an email address.' }),
  to: z.email({ error: () => 'The recipient: an email address.' }),
});
export type MailSettingsChange = z.infer<typeof MailSettingsChange>;
export type MailStatus = { configured: boolean; host: string | null; port: number | null; user: string | null; from: string | null; to: string | null };
// The trader's webhook: the address a chat gives one of its channels (Discord, Slack, Mattermost…), which the desk posts
// what is ticked to. Whoever holds it can write there: never sent back, its site alone is shown.
export const WebhookChange = z.object({
  url: z.string().trim().max(500).pipe(z.url({ protocol: /^https$/, error: () => 'The webhook’s address starts with https://.' })),
});
export type WebhookStatus = { configured: boolean; host: string | null };
// An alert of the account's watch (margin, day loss, a stock's report…) as the page receives it, at once and with a sound.
export type DeskAlert = { key: string; message: string; at: number };
export const IbkrLoginChange = z.object({
  login: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_.-]{1,64}$/, { error: () => 'The IBKR username: letters and digits, no space.' }),
  password: OneLine(128),
});
export type IbkrLoginChange = z.infer<typeof IbkrLoginChange>;
// The model's key given.
export const HermesKeysChange = z.object({ anthropicKey: DataKey });
export type HermesKeysChange = z.infer<typeof HermesKeysChange>;
