import { z } from 'zod';
import { msg } from './i18n.ts';
import { LIMIT_KINDS, type Check, type Currency, type FxRates, type LimitConfig, type OrderType, type PlanLevel, type Side, Ticker, type TradeSummary } from './schemas.ts';

// The lab: Hermes trades alone on the real daily history, from a capital, on a ledger of its own that reaches no
// broker. The engine keeps the clock: Hermes sees the bars up to it, places orders that fill from the next bar on,
// and says when it wants to be woken again.

// Off for now (22 Dec. 2026): what it answered was not clear enough. Its view, its routes, its MCP tools and Hermes' daily
// job for it are out of reach; its code, its tests and its database stay. `true` brings it all back.
export const LAB_ENABLED: boolean = false;

const LAB_RUN_STATUSES = ['ready', 'playing', 'paused', 'done', 'stuck'] as const;
export type LabRunStatus = (typeof LAB_RUN_STATUSES)[number];
const LAB_ORDER_STATUSES = ['working', 'filled', 'cancelled'] as const;
export type LabOrderStatus = (typeof LAB_ORDER_STATUSES)[number];
export const LAB_NOTE_KINDS = ['turn', 'review', 'lesson'] as const;
export type LabNoteKind = (typeof LAB_NOTE_KINDS)[number];

export const LAB_DEFAULTS = {
  capital: 10_000,
  maxTurns: 300,
  // The clock's first day: a year of bars behind it for the indicators to warm up.
  startDay: '2020-01-02',
  // The first day harvested.
  historyFrom: '2019-01-01',
  // A turn Hermes has not ended by then leaves the run stuck, nothing loops on its own.
  turnTimeoutMs: 15 * 60_000,
  // IBKR's fixed pricing on US stocks: per share, at least a dollar, at most one percent of the trade's value.
  commissionPerShareUsd: 0.005,
  commissionMinUsd: 1,
  commissionMaxPct: 1,
  // What the market takes against a fill that goes through it (at the market, a stop triggered): ticks past the price.
  slippageTicks: 1,
  // The most bars one turn's wake may run through: a wake on a fill alone, with nothing to fill, does not run to the end.
  maxBarsPerWake: 250,
  // A review of the stats is due after so many trades closed under a strategy version, or a fall of the NAV since it.
  reviewEveryTrades: 10,
  reviewOnDrawdownPct: 5,
  // No entry on a stock whose report falls within these calendar days after the clock.
  earningsBlackoutDays: 3,
  // A stock is traded only when it turned at least this much a day, on average over 20 bars, in dollars, on IBKR's
  // volume (minDollarVolumeOf for the other sources).
  minDollarVolume: 50_000_000,
  liquidityBars: 20,
  // A strategy version may propose trades for the paper account once it closed this many trades with this drawdown at worst.
  proposalMinTrades: 60,
  proposalMaxDrawdownPct: 10,
  // The risk open at once, all positions and waiting entries together, to their stops, in percent of the NAV: five
  // correlated trades stopped the same day are one bet, not five.
  maxOpenRiskPct: 4,
  // Stocks of one sector held or waiting at once (lab-universe.ts gives each its sector).
  maxPerSector: 2,
  // The history is split here. Before: the research period, where runs and backtests look for an edge, as often as they
  // like. From here: the holdout, played once per strategy version, frozen, by a run that takes it from another: the only
  // test the research never saw. A research run never plays past it.
  holdoutFrom: '2023-01-01',
} as const;

export const LAB_CURRENCIES = ['EUR', 'USD'] as const;
export type LabCurrency = (typeof LAB_CURRENCIES)[number];

const NAME_LENGTH = 60;
const TEXT_LENGTH = 4000;
const STRATEGY_LENGTH = 20_000;
const MAX_LEVELS = 20;
const MAX_TURNS = 5000;
const RULE_LENGTH = 600;
const SETUP_LENGTH = 40;
const MAX_SETUPS = 5;

const Limits = z.object(Object.fromEntries(LIMIT_KINDS.map((kind) => [kind, z.number().positive()])) as Record<(typeof LIMIT_KINDS)[number], z.ZodNumber>);

export const LabRunInput = z
  .object({
    name: z.string().trim().min(1).max(NAME_LENGTH),
    capital: z.number().positive().max(1e8).default(LAB_DEFAULTS.capital),
    baseCurrency: z.enum(LAB_CURRENCIES).default('EUR'),
    maxTurns: z.number().int().min(1).max(MAX_TURNS).default(LAB_DEFAULTS.maxTurns),
    startDay: z.iso.date().default(LAB_DEFAULTS.startDay),
    // The run stops there: a period Hermes has not seen, for a counter-test.
    endDay: z.iso.date().optional(),
    limits: Limits.optional(),
    // The strategy of another run, at one of its versions, taken over as this run's first: the same rules on another period.
    fromRun: z.object({ runId: z.string(), version: z.number().int().min(1) }).optional(),
    // Names, prices and dates masked from Hermes (lab-universe.ts, BLIND_UNIVERSE).
    blind: z.boolean().default(false),
  })
  .refine((run) => run.endDay === undefined || run.endDay > run.startDay, { error: () => msg('Le dernier jour doit suivre le premier.') });
export type LabRunInput = z.input<typeof LabRunInput>;

export const LabRunChange = z.object({
  name: z.string().trim().min(1).max(NAME_LENGTH).optional(),
  maxTurns: z.number().int().min(1).max(MAX_TURNS).optional(),
  limits: Limits.optional(),
});
export type LabRunChange = z.infer<typeof LabRunChange>;

// When Hermes wants the next turn: after so many bars, at the first fill, or when a close crosses a level. The first
// condition met ends the wait; every wait ends at the end of the history, or after LAB_DEFAULTS.maxBarsPerWake bars.
export const Wake = z
  .object({
    bars: z.number().int().min(1).max(60).optional(),
    onFill: z.boolean().optional(),
    levels: z.array(z.object({ symbol: Ticker, price: z.number().positive() })).max(MAX_LEVELS).optional(),
  })
  .refine((wake) => wake.bars !== undefined || wake.onFill === true || (wake.levels?.length ?? 0) > 0, { error: () => msg('Un réveil demande des bougies, une exécution ou un niveau.') });
export type Wake = z.infer<typeof Wake>;

export type LabRun = {
  id: string;
  name: string;
  createdAt: number;
  capital: number;
  baseCurrency: LabCurrency;
  // Fixed when the run is created, from the account's rates then.
  fxToBase: FxRates;
  startTime: number;
  // Where the run stops, when it does not run to the end of the history.
  endTime: number | null;
  // The last bar Hermes sees, by its opening time: orders fill from the bar after it.
  clock: number;
  status: LabRunStatus;
  turns: number;
  maxTurns: number;
  limits: LimitConfig;
  strategyVersion: number;
  cash: number;
  // Cash and positions at the clock's closes.
  nav: number;
  // The real time the turn in flight was opened at; null between turns.
  turnOpenedAt: number | null;
  // Why the run is paused or stuck, when the engine stopped it itself.
  notice: string | null;
  // Names, prices and dates masked from Hermes; the run's times are moved BLIND_SHIFT_DAYS on.
  blind: boolean;
  // The run and version its strategy was taken from, when it was.
  source: { runId: string; version: number } | null;
  // A holdout run: it starts at LAB_DEFAULTS.holdoutFrom or later, its strategy frozen.
  holdout: boolean;
  // SPY (or its blind alias) and the value the capital would have bought of it at the start, at the clock; price only,
  // its dividends left out.
  benchmark: string;
  benchmarkNav: number | null;
  // Where the bars it plays on come from, pinned at its creation: harvested again from another source since, its stocks
  // are read from their archive (IBKR's for every run before 20 Dec. 2026).
  barSource: LabBarSource;
  // Whether it plays the dividends and the earnings blackout, pinned as well: false for a run made before the companies'
  // events were harvested (every run before 21 Dec. 2026).
  companyEvents: boolean;
};

// The lab's bars: IBKR's TRADES bars or Alpaca's consolidated (SIP) ones, both adjusted for splits only, the dividends
// being the lab's own events. 'simulated', real in nothing, is a legacy label the desk no longer produces: the bars a
// harvest read from the former invented-price Simulation (until 0.4.0), kept readable for the runs played on them, and
// the showcase's generated ones (scripts/showcase/seed.ts). The CHECK of migration 051 still allows it.
export const LAB_BAR_SOURCES = ['ibkr', 'alpaca', 'simulated'] as const;
export type LabBarSource = (typeof LAB_BAR_SOURCES)[number];
// The liquidity floor on a run's bars. Alpaca's daily volume is the whole consolidated tape (odd lots, off-exchange
// prints, the hours around the session); IBKR's historical volume leaves out the trades it filters, 1.8 times less in
// median over the universe (1.24 to 2.53 by stock, 2019 to 2026, measured 21 Dec. 2026). The floor is IBKR's, raised
// that much on Alpaca's bars.
const CONSOLIDATED_VOLUME_RATIO = 1.8;
export const minDollarVolumeOf = (source: LabBarSource) => LAB_DEFAULTS.minDollarVolume * (source === 'alpaca' ? CONSOLIDATED_VOLUME_RATIO : 1);

export type LabPosition = { symbol: string; currency: Currency; qty: number; avgCost: number };

export type LabDecision = {
  thesis: string;
  invalidation: string;
  setup: string;
  strategyVersion: number;
  riskPct: number | null;
  checks: Check[];
  // The stop and target as placed: the legs move afterwards (a stop raised to the entry), the trade's R does not.
  // Absent on the orders placed before they were kept.
  stop?: number;
  target?: number;
};

export type LabOrder = {
  id: string;
  symbol: string;
  currency: Currency;
  side: Side;
  role: PlanLevel;
  orderType: OrderType;
  // Null at the market.
  price: number | null;
  qty: number;
  // Shared by an entry, its stop and its target.
  bracket: string;
  status: LabOrderStatus;
  placedAt: number;
  filledAt: number | null;
  // On the entry; the exits carry none.
  decision: LabDecision | null;
};

// A working order Hermes changed, at the run's clock: its price or size (the value before and after), or its
// cancellation. `log_start` marks an order placed before the changes were kept: a move before that left only its result.
export type LabOrderChange = { orderId: string; at: number; change: 'price' | 'qty' | 'cancel' | 'log_start'; before: number | null; after: number | null };

// Where a level of a trade's plan comes from: kept with the order when it was placed; rebuilt afterwards from the risk
// the guard measured then (the orders placed before 12 Dec. 2026 kept no stop); or the order's last price (neither kept:
// a move since would be in it).
export type LabLevelSource = 'placed' | 'risk' | 'order';

// A trade's plan, read from its first entry order: what Hermes asked and what the guard measured when it was placed.
export type LabTradePlan = {
  placedAt: number;
  orderType: OrderType;
  // The entry as placed; null at the market.
  entry: number | null;
  // The price the guard measured the risk from: the entry, or the last close for an order at the market.
  reference: number | null;
  qty: number;
  stop: number | null;
  stopSource: LabLevelSource | null;
  target: number | null;
  targetSource: LabLevelSource | null;
  // The risk Hermes asked, in percent of the NAV; null when he gave the shares.
  riskAsked: number | null;
  // The guard's measure of the risk to the stop, in percent of the NAV, and its limit then.
  riskPct: number | null;
  riskLimit: number | null;
  // The NAV at the bar the order was placed on, in the base currency.
  nav: number | null;
  thesis: string;
  invalidation: string;
  setup: string;
  strategyVersion: number;
};

// What happened to a trade, from its orders, their fills and their changes, at the run's clock.
export type LabTradeStep =
  // An entry order placed with its stop and target; a second one on the same position is an add.
  | { kind: 'placed'; at: number; orderType: OrderType; price: number | null; qty: number; stop: number | null; stopSource: LabLevelSource | null; target: number | null; targetSource: LabLevelSource | null }
  // A fill. `close`: the order Hermes sent to close at the market. `slippage`: what the lab took against the fill, per
  // share (a tick at the market and on a stop triggered at its price); `gap`: filled at the open, past its price.
  | { kind: 'fill'; at: number; role: PlanLevel; close: boolean; orderType: OrderType; orderPrice: number | null; qty: number; price: number; commission: number; slippage: number; gap: boolean; partial: boolean; add: boolean }
  // A working order moved, resized or cancelled by Hermes. `at` null: a move the records keep only the result of, its
  // `before` the plan's level (`rebuilt` when that level is).
  | { kind: 'change'; at: number | null; role: PlanLevel; change: 'price' | 'qty' | 'cancel'; before: number | null; after: number | null; rebuilt: boolean }
  // Hermes asked for the position to be closed at the market.
  | { kind: 'close'; at: number };

// How a trade left the market, by the order that filled its last exit; or still open, at the clock or at the run's end.
export const LAB_EXIT_REASONS = ['stop', 'target', 'closed', 'open', 'runEnded'] as const;
export type LabExitReason = (typeof LAB_EXIT_REASONS)[number];

// A trade as the lab page shows it: the summary, its plan, its life step by step, how it ended, and what the bars say.
export type LabTrade = TradeSummary & {
  // Its first entry's bracket: the drawings Hermes tied to the trade, while it is open.
  bracket: string | null;
  plan: LabTradePlan | null;
  steps: LabTradeStep[];
  exit: LabExitReason;
  // For a trade Hermes closed: the turn he did it in, its summary and the notes he wrote in it.
  closeTurn: { n: number; summary: string | null; notes: string[] } | null;
  // 1 R in the base currency: from the average entry to the planned stop, for the largest size held.
  risk: number | null;
  // The slippage of every fill, in the base currency: already in the fill prices, so in the P&L.
  slippage: number;
  // The worst and best the bars went from the average entry, per share, over the bars from the entry's to the exit's
  // (the clock's while open), whole bars both: their order within a day is unknown.
  excursion: { bars: number; adverse: number; favourable: number } | null;
  // From this clock on its orders' changes are kept; null when kept since they were placed.
  changesFrom: number | null;
};

type LabEventKind = 'fill' | 'cancelled' | 'level' | 'dividend' | 'end' | 'cap';
export type LabEvent = { at: number; kind: LabEventKind; symbol: string | null; text: string };

export type LabEquityPoint = { time: number; nav: number; cash: number };
export type LabStrategy = { version: number; writtenAt: number; body: string; reason: string; rules?: LabSetupRule[] };
export type LabNote = { id: string; writtenAt: number; kind: LabNoteKind; body: string };
export type LabTurn = {
  n: number;
  clockStart: number;
  clockEnd: number | null;
  // What Hermes asked at the turn's end, and what the clock ran through on it: the events the next turn opens on.
  wake: Wake | null;
  events: LabEvent[];
  summary: string | null;
  openedAt: number;
  endedAt: number | null;
};

export type LabSymbol = {
  symbol: string;
  name: string;
  currency: Currency;
  exchange: string;
  minTick: number;
  isin: string | null;
  bars: number;
  from: number | null;
  to: number | null;
  harvestedAt: number | null;
  failed: string | null;
  source: LabBarSource;
  adjustment: string;
};

// source: where the next harvest reads, Alpaca once its keys are set; sources: those of the stocks harvested now.
export type HarvestStatus = { running: boolean; done: number; total: number; current: string | null; failed: { symbol: string; error: string }[]; source: LabBarSource; sources: LabBarSource[] };

export type LabState = {
  run: LabRun;
  positions: (LabPosition & { marketPrice: number })[];
  orders: LabOrder[];
  // The events of the turn in flight or the last one: what Hermes was told.
  events: LabEvent[];
  strategy: LabStrategy | null;
  turn: LabTurn | null;
  // Hermes must read its stats and write a review (or a new version) before any new entry.
  reviewDue: boolean;
};

// A company's dated event the lab knows: a report (its day; the EPS reported as amount when known) or a dividend by
// its ex-date (its amount a share).
const LAB_EVENT_KINDS = ['report', 'dividend'] as const;
// knownAt: when the lab harvested it; a run reads only the events known at its creation.
export type LabCompanyEvent = { symbol: string; kind: (typeof LAB_EVENT_KINDS)[number]; day: string; amount: number | null; knownAt: number };

// A trade Hermes proposes for the paper account from a strategy the lab has proved: the trader opens it in the ticket,
// or dismisses it. Never an order by itself.
const LAB_PROPOSAL_STATUSES = ['proposed', 'opened', 'dismissed'] as const;
export type LabProposalStatus = (typeof LAB_PROPOSAL_STATUSES)[number];
export type LabProposal = {
  id: string;
  runId: string;
  runName: string;
  symbol: string;
  side: Side;
  orderType: OrderType;
  entry: number | null;
  stop: number;
  target: number;
  riskPct: number;
  thesis: string;
  invalidation: string;
  setup: string;
  at: number;
  status: LabProposalStatus;
};
export const LabProposalChange = z.object({ status: z.enum(['opened', 'dismissed']) });
// A harvest asked for: `replace`, the stocks harvested from another source read again from Alpaca.
export const HarvestRequest = z.object({ replace: z.boolean().optional() });

// A backtest Hermes ran on the run's stocks up to its clock: the rules as it gave them, what they made, and when.
export type BacktestResult = {
  from: number;
  to: number;
  symbols: number;
  signals: number;
  trades: number;
  winRate: number | null;
  expectancyR: number | null;
  profitFactor: number | null;
  totalR: number | null;
  returnPct: number;
  maxDrawdownPct: number;
  sharpe: number | null;
  // Share of the sessions with a position open, in percent.
  exposurePct: number;
  benchmarkReturnPct: number | null;
  beta: number | null;
  alphaPct: number | null;
  byYear: { year: string; trades: number; totalR: number | null; returnPct: number }[];
};
export type LabBacktest = { id: string; createdAt: number; clock: number; name: string; spec: Record<string, unknown>; result: BacktestResult };

// One setup of a strategy as rules a trader could follow by hand on a chart. Its name is the one its orders carry; every
// other field is optional while the versions written before have none.
const ruleText = (what: string) => z.string().trim().min(1).max(RULE_LENGTH).optional().describe(what);
export const LabSetupRule = z.strictObject({
  setup: z.string().trim().min(1).max(SETUP_LENGTH).describe('The setup\'s name, the same as its orders\' setup.'),
  timeframe: ruleText('The bars it reads: the daily, the weekly for the trend.'),
  universe: ruleText('The stocks it trades and the filters they must pass (trend, liquidity, sector, the benchmark).'),
  entry: ruleText('The trigger: the condition on a bar\'s close, the order type and its price.'),
  stop: ruleText('Where the stop goes and how it is computed.'),
  exit: ruleText('The target, a time exit, how the stop is moved.'),
  size: ruleText('The size: the risk in percent of the NAV.'),
  invalidation: ruleText('What voids the setup before the entry fills, or afterwards.'),
});
export type LabSetupRule = z.infer<typeof LabSetupRule>;
export const LabStrategyInput = z.object({
  body: z.string().trim().min(1).max(STRATEGY_LENGTH),
  reason: z.string().trim().min(1).max(TEXT_LENGTH),
  rules: z.array(LabSetupRule).min(1).max(MAX_SETUPS).optional().describe('Each setup of the version as rules the trader could follow by hand, numbers and indicator settings included.'),
});

// A strategy version's figures in one run, since it was written: what a review and a proposal read.
export type LabVersionRecord = { version: number; writtenAt: number; closed: number; maxDrawdownPct: number };
// Where the version in force stands on the way to proof: its figures in this run, and the run that plays its holdout,
// none yet, this one, or another.
export type LabProof = {
  record: LabVersionRecord;
  holdout: { runId: string; name: string; status: LabRunStatus; self: boolean; returnPct: number; benchmarkPct: number | null; record: LabVersionRecord | null } | null;
};
export const LabNoteInput = z.object({ kind: z.enum(LAB_NOTE_KINDS), body: z.string().trim().min(1).max(TEXT_LENGTH) });

// The bars a lab chart shows, the page's and the engine's default alike.
export const LAB_BARS_SHOWN = 400;
