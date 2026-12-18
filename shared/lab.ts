import { z } from 'zod';
import { msg } from './i18n.ts';
import { LIMIT_KINDS, type Check, type Currency, type LimitConfig, type OrderType, type PlanLevel, type Side, Ticker } from './schemas.ts';

// The lab: Hermes trades alone on the real daily history, from a capital, on a ledger of its own that reaches no
// broker. The engine keeps the clock: Hermes sees the bars up to it, places orders that fill from the next bar on,
// and says when it wants to be woken again.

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
  // A stock is traded only when it turned at least this much a day, on average over 20 bars, in dollars.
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
  fxToBase: Record<Currency, number>;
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
};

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

type LabEventKind = 'fill' | 'cancelled' | 'level' | 'dividend' | 'end' | 'cap';
export type LabEvent = { at: number; kind: LabEventKind; symbol: string | null; text: string };

export type LabEquityPoint = { time: number; nav: number; cash: number };
export type LabStrategy = { version: number; writtenAt: number; body: string; reason: string };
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
};

export type HarvestStatus = { running: boolean; done: number; total: number; current: string | null; failed: { symbol: string; error: string }[] };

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
export type LabCompanyEvent = { symbol: string; kind: (typeof LAB_EVENT_KINDS)[number]; day: string; amount: number | null };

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

export const LabStrategyInput = z.object({ body: z.string().trim().min(1).max(STRATEGY_LENGTH), reason: z.string().trim().min(1).max(TEXT_LENGTH) });
export const LabNoteInput = z.object({ kind: z.enum(LAB_NOTE_KINDS), body: z.string().trim().min(1).max(TEXT_LENGTH) });

// The bars a lab chart shows, the page's and the engine's default alike.
export const LAB_BARS_SHOWN = 400;
