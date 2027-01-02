import { formatCount, formatPct, formatQuote } from './format.ts';
import { t } from './text.ts';
import { deskTimeZone } from './time.ts';
import type { MarketRefusal, PlanIssue } from './risk.ts';
import { foreignListing, indexTicker, isMetal, type Check, type CloseUnit, type CoachingKind, type LimitChangeKind, type OrderType, type PlanLevel, type Quotes, type QuoteSession, type ReviewVerdict, type RuleStatus, type Side, type AccountChoice, type Tif } from './schemas.ts';

// The desk's words: the trading vocabulary kept the same everywhere, on the page, in the engine's refusals and in the alerts to Hermes.

export const LEVEL_COPY: Record<PlanLevel, { label: string; subject: string; object: string }> = {
  target: { label: 'Target', subject: 'The target', object: 'the target' },
  entry: { label: 'Entry', subject: 'The entry', object: 'the entry' },
  stop: { label: 'Stop', subject: 'The stop', object: 'the stop' },
};

// short: on a chart line or a button, where "sell short" would not fit.
export const SIDE_COPY: Record<Side, { label: string; short: string; verb: string; sent: string; newPlan: string }> = {
  LONG: { label: 'Buy', short: 'Buy', verb: 'Buy', sent: 'Buy order sent', newPlan: 'Buy' },
  SHORT: {
    label: 'Sell short',
    short: 'Sell',
    verb: 'Sell short',
    sent: 'Short sale sent',
    newPlan: 'Sell',
  },
};

// `lamp`: a phone's, beside the stock and its report.
export const MODE_COPY: Record<AccountChoice, { account: string; lamp: string; money: string }> = {
  paper: { account: 'Demo account', lamp: 'Demo', money: 'simulated money' },
  live: { account: 'Live account', lamp: 'Live', money: 'real money' },
  sim: { account: 'Simulation', lamp: 'Sim', money: 'US stocks, Alpaca, 15 min delayed' },
};

const named = (account: AccountChoice) => (account === 'sim' ? 'the Simulation' : `the ${MODE_COPY[account].account.toLowerCase()}`);
// The account changed from another device, or by the engine: told by the page that showed the one before, once on the new one.
export const accountMoved = (from: AccountChoice, to: AccountChoice) => t('This page was on {from}. The desk is now on {to}.', { from: named(from), to: named(to) });
// The same, for a click that page made meanwhile.
export const accountMovedRefusal = (from: AccountChoice, to: AccountChoice) => t('Nothing was sent: this page was on {from}, the desk is now on {to}.', { from: named(from), to: named(to) });

// Where the account's orders go, in the trader's messages: at IBKR on the paper and live accounts, or in the Simulation.
export const atBroker = (simulated: boolean | undefined) => (simulated ? 'in the Simulation' : 'at IBKR');

// What a note of Hermes is, in the journal and in its notice; one on a stock goes by "By stock" in the journal.
export const NOTE_LABEL: Record<CoachingKind | 'stock', string> = {
  weekly: 'Weekly review',
  review: 'Observation review',
  signal: 'Daily signal',
  stock: 'By stock',
  note: 'Note',
  conversation: 'Conversation',
};

// The unit of a price alert that waits for a bar's close: "1 h close".
export const CLOSE_UNIT_COPY: Record<CloseUnit, string> = {
  '5m': '5 min',
  '15m': '15 min',
  '30m': '30 min',
  '1h': '1 h',
  '2h': '2 h',
  '4h': '4 h',
  '1D': '1 day',
};

export const QUOTES_COPY: Record<Quotes, string | null> = {
  realtime: null,
  delayed: 'Quotes delayed by 15 min',
  alpaca: 'Real Alpaca prices from every US venue, delayed by 15 min. The Simulation fills your orders at these prices.',
  unavailable: 'Alpaca covers US stocks only: no price for this one in the Simulation',
};

export const LIMIT_COPY: Record<LimitChangeKind, string> = {
  TRADE_RISK_PCT: 'Risk on this trade',
  POSITION_PCT: 'Position size',
  DAY_LOSS_PCT: 'Day loss if stopped out',
  TRADES_PER_DAY: 'Trades today',
  MARGIN_CUSHION_PCT: 'Margin cushion',
  DAY_LOCK: 'Day lock',
};

// Why the day's lock holds an order that opens or adds to a position, and until when; null while it holds none.
export function dayLockMessage(reached: readonly Check[]): string | null {
  const first = reached[0];
  if (!first) return null;
  const why =
    first.kind === 'TRADES_PER_DAY'
      ? t('limit of {trades} a day reached', { trades: t('{count} trades', { count: first.limit }) })
      : Number.isFinite(first.measured)
        ? t('day loss of {loss}, your limit is {limit}', { loss: formatPct(first.measured, 2), limit: formatPct(first.limit, 2) })
        : 'day loss unknown, IBKR has not given it yet';
  // The desk's midnight, named by its zone's city: "Europe/Paris" is Paris.
  const city = deskTimeZone.split('/').at(-1)!.replaceAll('_', ' ');
  return t('Day lock ({why}): no new entry order before midnight, desk time ({city}). Exits, stops and cancels still go.', { why, city });
}

export function planIssueMessage(issue: PlanIssue, side: Side): string {
  const long = side === 'LONG';
  switch (issue) {
    case 'MISSING_PRICE':
      return 'A price is missing.';
    case 'NON_POSITIVE_PRICE':
      return 'A price must be positive.';
    case 'STOP_WRONG_SIDE':
      return long ? 'The stop must be below the entry.' : 'The stop must be above the entry.';
    case 'TARGET_WRONG_SIDE':
      return long ? 'The target must be above the entry.' : 'The target must be below the entry.';
  }
}

export function marketRefusalMessage(refusal: MarketRefusal): string {
  const price = formatQuote(refusal.last);
  if (refusal.kind === 'STOP_CROSSED') return t('The stop is already crossed, the price is at {price}: it would trigger on entry.', { price });
  if (refusal.kind === 'EXIT_THROUGH_MARKET') {
    return refusal.role === 'stop'
      ? t('This stop would trigger at once, the price is at {price}. To exit now, use a market order.', { price })
      : t('This target would fill at once, the price is at {price}. To exit now, use a market order.', { price });
  }
  return refusal.side === 'LONG'
    ? t('A buy stop below the price would fill at market right away, the price is at {price}. Use a limit or a market order.', { price })
    : t('A sell stop above the price would fill at market right away, the price is at {price}. Use a limit or a market order.', { price });
}

export const offTickMessage = (level: PlanLevel, tick: number) => t('{level} is not on the tick size ({tick}).', { level: LEVEL_COPY[level].subject, tick: String(tick) });

// A plan against the shares held: say what is held, and where to close it.
export const againstPositionMessage = (symbol: string, held: number) =>
  held > 0
    ? t('You hold {qty} {symbol}: a short trade would reverse the position with its stop and target still working. Close it first with a single market order.', { qty: formatCount(held), symbol })
    : t('You are short {qty} {symbol}: a long trade would reverse the position with its stop and target still working. Close it first with a single market order.', { qty: formatCount(-held), symbol });

export const chartOnlyMessage = (symbol: string) => {
  const foreign = foreignListing(symbol);
  if (indexTicker(symbol)) return t('{symbol} is an index: chart only, no orders.', { symbol });
  if (isMetal(symbol)) return t('{symbol} is a spot metal: chart only, no orders.', { symbol });
  if (foreign) return t('{symbol} is quoted in {currency}, a currency the desk does not trade: chart only, no orders.', { symbol, currency: foreign.currency });
  return t('{symbol} is a continuous future: chart only, no orders.', { symbol });
};
// What IBKR refuses on a cryptocurrency (its contract lists no STP, no OCA): the desk says it before sending.
export const CRYPTO_RULES = {
  orderType: 'IBKR takes no stop order on a cryptocurrency: market or limit only.',
  legs: 'IBKR takes no attached stop or target on a cryptocurrency: the position stays unprotected at the broker.',
  amount: 'A market buy of a cryptocurrency is for an amount, in its currency: enter the amount.',
};

// A verdict against the plan of a desk order, its stop and its target. The ids stay those of the verdicts kept.
export const VERDICT_COPY: Record<ReviewVerdict, string> = {
  plan_followed: 'Plan followed',
  early_exit: 'Early exit',
  ignored_invalidation: 'Stop not respected',
  wrong_thesis: 'Stopped out',
  lucky_win: 'Lucky win',
};
// What each verdict means, for Hermes.
export const VERDICT_MEANING: Record<ReviewVerdict, string> = {
  plan_followed: 'exit at the target, or as the plan said',
  wrong_thesis: 'exit at the stop as placed: the plan held, the setup failed',
  early_exit: 'closed before the stop and the target',
  ignored_invalidation: 'stop moved away, cancelled or missing, ending in a loss',
  lucky_win: 'same breach, ending in a gain',
};

// A rule's state, as a word after "A rule".
export const RULE_STATUS_COPY: Record<RuleStatus, string> = { proposed: 'proposed', adopted: 'adopted', rejected: 'rejected', retired: 'retired' };

// An order type as the ticket offers it, and in a sentence ("Limit order").
export const ORDER_TYPE_COPY: Record<OrderType, { label: string; title: string; word: string }> = {
  LMT: { label: 'Limit', title: 'Fills at the entry price or better', word: 'limit' },
  STP: { label: 'Stop', title: 'Triggers when the price reaches the entry', word: 'stop' },
  STPLMT: { label: 'Stop limit', title: 'Triggers at the stop and places a limit: the only stop that fills outside regular hours', word: 'stop limit' },
  MKT: { label: 'Market', title: 'Fills at once at the market price', word: 'at market' },
};

// How long an order works, as the ticket offers it; tag: in the working orders' list.
export const TIF_COPY: Record<Tif, { label: string; tag: string; title: string }> = {
  DAY: { label: 'Day', tag: 'Day', title: 'Valid for the day’s session, cancelled at the close' },
  GTC: { label: 'Good till cancelled', tag: 'GTC', title: 'Kept until it fills or is cancelled (IBKR cancels it at the end of the next quarter at the latest)' },
};
// A trailing stop, on its chart line and in the lists.
export const TRAILING_STOP = 'Trailing stop';

// A trade outside the regular session, tagged on the chart's price axis.
export const SESSION_COPY: Record<QuoteSession, { tag: string; label: string }> = {
  regular: { tag: '', label: 'Regular session' },
  pre: { tag: 'PRE', label: 'Pre-market' },
  post: { tag: 'POST', label: 'After-hours' },
  overnight: { tag: 'OVN', label: 'Overnight' },
};
