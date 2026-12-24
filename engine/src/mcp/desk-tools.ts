import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { behaviourOf } from '../../../shared/behaviour.ts';
import { VERDICT_COPY, VERDICT_MEANING } from '../../../shared/copy.ts';
import {
  COACHING_KINDS,
  CoachingNoteInput,
  REVIEW_VERDICTS,
  RuleProposal,
  SCAN_CODES,
  SCAN_MARKETS,
  TradeReviewInput,
  awaitsReview,
  type Account,
  type CoachingKind,
  type CoachingNote,
  type Limits,
  type ObservationState,
  type TradeSummary,
  type Company,
  type ScanCode,
  type ScanMarket,
  type ScanRow,
  type Watchlist,
} from '../../../shared/schemas.ts';
import type { CoachingStore } from '../coaching/coaching-store.ts';
import { MAX_PROPOSED, type RulesStore } from '../coaching/rules-store.ts';
import { pricePath, type BarSource } from '../trades/price-path.ts';
import { DAY_MS, deskTime, deskTimeZone } from '../../../shared/time.ts';
import { language, t } from '../../../shared/i18n.ts';
import type { MarketContext } from '../../../shared/market-context.ts';
import { usMarket } from '../broker/alpaca-market.ts';
import { DESK_CLOCK, READ_ONLY, readable, refusal, WRITE_ONCE } from './common.ts';
import { DISCREET_NOTE, discreetAccount, discreetBehaviour, discreetPosition, discreetReport, discreetTrade, maskAmounts } from './discreet.ts';
import type { JournalReader } from '../trades/journal-reader.ts';
import { MAX_TAGS, tagName, type JournalTags } from '../../../shared/journal-tags.ts';

const DEFAULT_LIST = 20;
const MAX_LIST = 200;
const DEFAULT_ALERT_DAYS = 7;
const MAX_ALERT_DAYS = 90;

// What the MCP tools read and write. Nothing here reaches the broker's orders.
export type DeskReader = {
  trades: () => TradeSummary[];
  account: () => Account;
  // The live account's journal while the desk is on another account; null on the live account itself.
  liveJournal: JournalReader | null;
  limits: () => Limits;
  bars: BarSource;
  alertsSince: (since: number) => { message: string; sentAt: number }[];
  coaching: CoachingStore;
  rules: RulesStore;
  // The trader's setups and mistakes, as the Rules view keeps them.
  journalTags: () => JournalTags;
  observation: () => ObservationState;
  // A company's profile and dated events (reports, dividends, splits), by symbol; null when the desk has none.
  company: (symbol: string) => Promise<Company | null>;
  // The stock's market context from the broker (shortable, implied volatility, relative strength, regime, implied move); null without one.
  marketContext: (symbol: string) => Promise<MarketContext | null>;
  // The desk's lists: the stocks it follows, by list.
  watchlists: () => Watchlist[];
  // The broker's market scanner: the listings a scan ranks first on a market.
  scan: (code: ScanCode, market: ScanMarket) => Promise<ScanRow[]>;
  // Discreet mode, the trader's choice: the account read as proportions, never an amount nor a quantity.
  discreet: () => boolean;
  // What was done, told to the page talking with Hermes, if one is; `open` names the page it leads to.
  told?: (text: string, open?: 'journal') => void;
  // A note just kept in the journal, told to the pages.
  onNote?: (note: CoachingNote) => void;
  // Whether a scheduled job posts a note of this kind on Discord too, the trader's choice.
  noteToDiscord: (kind: CoachingKind) => boolean;
  now: () => number;
};

// Hermes sends no message for a job whose answer is that word alone.
const JOURNAL_ONLY = 'The trader reads this kind of note in the journal alone, not on Discord. In a scheduled job, once every note is recorded, reply exactly [SILENT] and nothing else. In a conversation, answer him as usual.';

const MONEY_NOTE =
  `Prices are in the stock's own currency, a London stock's in pence (currency GBX, a hundredth of a pound); pnl and commissions in the account's base currency (baseCurrency), a USD trade converted at its fills' exchange rate, so pnl is not (exit − entry) × qty in dollars. r is pnl over the risk to the planned stop, both in the base currency. Times are ${deskTimeZone}.`;

// A trade with its setup and mistakes by the names the trader gave them; list_rules has their ids.
function named(trade: TradeSummary, { setups, mistakes }: JournalTags): TradeSummary {
  const mistakeNames = (ids: readonly string[]) => ids.map((id) => tagName(mistakes, id));
  return {
    ...trade,
    setup: trade.setup && tagName(setups, trade.setup),
    mistakes: mistakeNames(trade.mistakes),
    decision: trade.decision && { ...trade.decision, ...(trade.decision.setup && { setup: tagName(setups, trade.decision.setup) }) },
    review: trade.review && { ...trade.review, mistakes: mistakeNames(trade.review.mistakes) },
  };
}

// The live journal, or the refusal to give when the desk has none open.
const liveJournalOr = (desk: DeskReader): JournalReader | { error: ReturnType<typeof refusal> } => desk.liveJournal ?? { error: refusal(t('Le journal du compte réel n’est pas ouvert sur ce poste.')) };

export function registerDeskTools(server: McpServer, desk: DeskReader): void {
  server.registerTool(
    'get_market_context',
    {
      description:
        "A stock's market context from the broker, read when asked (allow a few seconds): whether it can be shorted and how many shares are available to borrow; its options' implied volatility today, in percent, with its rank and percentile over the last year; its return against the S&P 500, the Nasdaq 100 and, for a stock listed in dollars, its sector's ETF (SMH for semiconductors, IGV software, XBI biotechnology, else the sector's SPDR: XLK, XLV, XLF…) over 20, 60 and 120 sessions; the market's regime (VIX, S&P 500 against its 50- and 200-day averages); and the move its at-the-money straddle prices in, to the nearest expiry and through the next report. A part the broker refuses is null.",
      inputSchema: { symbol: z.string() },
      annotations: READ_ONLY,
    },
    async ({ symbol }) => {
      const found = await desk.marketContext(symbol).catch((failure: unknown) => refusal(failure instanceof Error ? failure.message : String(failure)));
      if (found && 'isError' in found) return found;
      return found ? readable(found) : readable({ symbol, context: null, note: 'No market context: not a stock the desk follows, or no broker.' });
    },
  );
  server.registerTool(
    'list_trades',
    {
      description:
        `Trades of the Flight Desk account (paper or live, as account.mode says; account: live reads the real account's journal when the desk is on another account), newest first, rebuilt from IBKR fills. A trade sent from the desk's ticket carries its decision: the order's entry, stop and target (the older ones also a thesis and an invalidation). A trade placed elsewhere (TWS, the phone) has none, which is allowed. Each carries its setup (picked in the ticket, or set afterwards by the trader) and the mistakes the trader tagged once it closed, by their names (the lists are in list_rules), and Hermes' verdict if any. pnl is net of commissions. ${MONEY_NOTE}`,
      inputSchema: {
        account: z.enum(['current', 'live']).default('current').describe('live: the real account, from its journal when the desk is on another account.'),
        status: z.enum(['closed', 'open', 'all']).default('closed'),
        unreviewed_only: z.boolean().default(false).describe('Only closed trades with a decision and no verdict yet.'),
        since: z.iso.date().optional().describe(`Opened on or after this day (YYYY-MM-DD), from midnight in ${deskTimeZone}.`),
        limit: z.number().int().min(1).max(MAX_LIST).default(DEFAULT_LIST),
      },
      annotations: READ_ONLY,
    },
    async ({ account, status, unreviewed_only, since, limit }) => {
      const from = since ? deskTime(since) : 0;
      const journal = account === 'live' && desk.account().mode !== 'live' ? liveJournalOr(desk) : null;
      if (journal && 'error' in journal) return journal.error;
      const trades = (journal ? journal.trades() : desk.trades())
        .filter((t) => t.openedAt >= from)
        .filter((t) => status === 'all' || (status === 'closed') === (t.closedAt !== null))
        .filter((t) => !unreviewed_only || awaitsReview(t));
      const tags = desk.journalTags();
      const shown = trades.slice(0, limit).map((trade) => named(trade, tags));
      const { baseCurrency, fxToBase } = desk.account();
      return readable(desk.discreet() ? { discreet: true, note: DISCREET_NOTE, baseCurrency, trades: shown.map((trade) => discreetTrade(trade, fxToBase)) } : { baseCurrency, trades: shown });
    },
  );

  server.registerTool(
    'get_behaviour',
    {
      description:
        `The trader's habits over the last days, from the closed trades: by time held (< 15 min to > 5 days), by the hour the trade opened (${deskTimeZone}), trades a day (busy days of 10 and more against quiet ones of 3 and fewer), re-entries within 15 min of a loss on the same stock, and the weight of the 5 % largest wins and losses. Each cut: trades, wins, pnl in the base currency. Cite them with their figures in the weekly review: where the trader makes and loses money, not only the averages.`,
      inputSchema: { days: z.number().int().min(1).max(366).default(30).describe('The closed trades of the last so many days.') },
      annotations: READ_ONLY,
    },
    async ({ days }) => {
      const from = desk.now() - days * DAY_MS;
      const closed = desk.trades().flatMap((t) => (t.closedAt !== null && t.pnl !== null && t.closedAt >= from ? [{ symbol: t.symbol, openedAt: t.openedAt, closedAt: t.closedAt, pnl: t.pnl }] : []));
      const { baseCurrency, nav } = desk.account();
      const behaviour = behaviourOf(closed);
      return readable({ lastDays: days, baseCurrency, closedTrades: closed.length, ...(desk.discreet() ? { discreet: true, note: DISCREET_NOTE, ...discreetBehaviour(behaviour, nav) } : behaviour) });
    },
  );

  server.registerTool(
    'get_trade',
    {
      description:
        `One trade with its decision, its setup and the mistakes the trader tagged, its verdict and the price path from before the entry to after the exit (OHLCV bars, each at its opening time), to judge whether the exit followed the plan: the stop and the target (the invalidation too on the older decisions). ${MONEY_NOTE}`,
      inputSchema: { trade_id: z.string().min(1) },
      annotations: READ_ONLY,
    },
    async ({ trade_id }) => {
      const found = desk.trades().find((t) => t.id === trade_id);
      if (!found) return refusal(t('Trade introuvable : {id}.', { id: trade_id }));
      const trade = named(found, desk.journalTags());
      const { baseCurrency, fxToBase } = desk.account();
      const shown = desk.discreet() ? { discreet: true, note: DISCREET_NOTE, ...discreetTrade(trade, fxToBase) } : trade;
      return readable({ ...shown, baseCurrency, pricePath: await pricePath(trade, desk.bars, desk.now()) });
    },
  );

  server.registerTool(
    'get_company',
    {
      description:
        "A followed stock's profile and dated events from Eulerpool: sector, industry, country, employees; earnings reports past (EPS estimate and actual) and announced; dividends by ex-date; splits. Null when the desk has no fundamentals for it. Use it to place a trade against its next report or ex-dividend date.",
      inputSchema: { symbol: z.string().min(1).max(20) },
      annotations: READ_ONLY,
    },
    async ({ symbol }) => readable(await desk.company(symbol.trim().toUpperCase())),
  );

  server.registerTool(
    'list_watchlists',
    {
      description: "The desk's watchlists: each list's name and the stocks in it, in the trader's order. The stocks the desk follows, whose bars get_bars and get_indicators read.",
      annotations: READ_ONLY,
    },
    async () => readable(desk.watchlists().map(({ id, name, symbols }) => ({ id, name, symbols }))),
  );

  server.registerTool(
    'run_scanner',
    {
      description:
        "IBKR's market scanner, beyond the desk's lists: the stocks a scan ranks first on a market, up to 20, each with its rank, ticker, name, currency and primary exchange (no price: read its bars). Scans: TOP_PERC_GAIN and TOP_PERC_LOSE (the day's largest rises and falls), MOST_ACTIVE (traded value), HOT_BY_VOLUME (volume against its usual), HIGH_VS_52W_HL and LOW_VS_52W_HL (nearest their 52-week high or low). Markets: US (major exchanges, $5 and over), PARIS (Euronext Paris), XETRA, HK (Hong Kong). A scan is kept 5 minutes. A stock it lists can be read like a followed one: get_bars first has the desk follow it, then get_market_context, get_indicators, get_fundamentals. IBKR refuses a market whose data the account does not subscribe to: the error says so.",
      inputSchema: { scan: z.enum(SCAN_CODES), market: z.enum(SCAN_MARKETS) },
      annotations: READ_ONLY,
    },
    async ({ scan, market }) => {
      const rows = await desk.scan(scan, market).catch((failure: unknown) => refusal(failure instanceof Error ? failure.message : String(failure)));
      return 'isError' in rows ? rows : readable({ scan, market, rows });
    },
  );

  server.registerTool(
    'get_account',
    {
      description:
        'The desk\'s language (`language`: en or fr), the one you write to the trader in; `usMarket`, the US market now (`open` or not) and its next sessions, the only calendar to quote; and the account now: NAV, P&L of the day (since midnight in the desk\'s time zone, measured on the account\'s value: not IBKR\'s daily P&L, whose day ends on its own clock), open risk, margin cushion, positions, working orders, trades sent today, and the risk limits in force (percent of NAV unless named otherwise). In discreet mode (the trader\'s choice in the Réglages) every amount comes as a percent of the account and no quantity is given: work in proportions and in R, never ask for an amount. With account: live while the desk is on another account, the real account from its journal: its last value from the Flex statements, the positions the recorded fills leave open with the stop and target the desk gave them; no order placed outside the desk, no price of the day.',
      inputSchema: { account: z.enum(['current', 'live']).default('current') },
      annotations: READ_ONLY,
    },
    async ({ account }) => {
      const current = desk.account();
      const discreet = desk.discreet();
      if (account !== 'live' || current.mode === 'live') return readable({ language: language(), usMarket: usMarket(desk.now()), ...(discreet ? { note: DISCREET_NOTE } : {}), account: discreet ? discreetAccount(current) : current, limits: desk.limits() });
      const journal = liveJournalOr(desk);
      if ('error' in journal) return journal.error;
      const positions = journal.positions();
      return readable({
        language: language(),
        usMarket: usMarket(desk.now()),
        source: 'journal',
        note: positions.confirmed
          ? t('Le poste est sur le compte {mode} : le compte réel d’après son journal et l’instantané de sa dernière session (positions et valeur telles qu’IBKR les listait), sans les ordres placés hors du poste ni les cours du jour.', { mode: current.mode })
          : t('Le poste est sur le compte {mode} et aucune session réelle n’a laissé d’instantané : les positions sont déduites des exécutions seules, non confirmées (une vente d’avant l’historique ou un symbole renommé laissent une position fantôme). Une connexion au compte réel les confirme.', { mode: current.mode }),
        mode: 'live',
        ...(discreet ? { discreet: true, note: DISCREET_NOTE } : {}),
        lastValue: discreet ? (journal.lastValue() && { at: journal.lastValue()!.at }) : journal.lastValue(),
        positionsConfirmed: positions.confirmed,
        snapshotAt: positions.snapshotAt,
        positions: discreet ? positions.list.map(discreetPosition) : positions.list,
        limits: desk.limits(),
      });
    },
  );

  server.registerTool(
    'get_observation_report',
    {
      description:
        "The trader's month of observation: during it no risk limit blocks an order, each is measured and kept with it. The window (since, until; active or over), the orders sent and how many broke a limit, each limit broken (orders, worst measure against the limit, percent of NAV unless named otherwise), the risk taken per trade (% of NAV to the stop), the orders of the busiest day, the stops moved or cancelled, the closed trades (wins, losses, pnl in the base currency, mean and worst R) and the trades opened without a decision (placed outside the desk, which is allowed). The ground for the assessment asked at its end, with list_trades.",
      annotations: READ_ONLY,
    },
    async () => {
      const { active, last, report } = desk.observation();
      const dates = (w: { since: number; until: number } | null) => w && { since: DESK_CLOCK.format(w.since), until: DESK_CLOCK.format(w.until) };
      const told = report && (desk.discreet() ? discreetReport(report, desk.account().nav) : report);
      return readable({ active: active !== null, window: dates(last), ...(desk.discreet() ? { discreet: true, note: DISCREET_NOTE } : {}), report: told && { ...told, window: dates(told.window), limitChanges: told.limitChanges.map((c) => ({ ...c, at: DESK_CLOCK.format(c.at) })) } });
    },
  );

  server.registerTool(
    'list_alerts',
    {
      description: 'Alerts the desk sent to the trader on Discord (margin, day loss, company events on a stock held, price alerts reached, session summary), newest first.',
      inputSchema: { days: z.number().int().min(1).max(MAX_ALERT_DAYS).default(DEFAULT_ALERT_DAYS) },
      annotations: READ_ONLY,
    },
    async ({ days }) => {
      const alerts = desk.alertsSince(desk.now() - days * DAY_MS);
      return readable(desk.discreet() ? alerts.map((alert) => ({ ...alert, message: maskAmounts(alert.message) })) : alerts);
    },
  );

  server.registerTool(
    'list_coaching_notes',
    {
      description: `Your notes already written, newest first, each with its kind (${COACHING_KINDS.join(', ')}).`,
      inputSchema: { limit: z.number().int().min(1).max(MAX_LIST).default(DEFAULT_LIST) },
      annotations: READ_ONLY,
    },
    async ({ limit }) => readable(desk.coaching.notes(limit)),
  );

  server.registerTool(
    'record_review',
    {
      description: `Record the verdict on a closed trade, once: it cannot be changed afterwards. Judge whether the plan was followed, never the outcome alone. Only a trade sent from the desk, with its decision. Verdicts: ${REVIEW_VERDICTS.map((v) => `${v} (${VERDICT_COPY[v]}: ${VERDICT_MEANING[v]})`).join('; ')}. Reasons in the desk's language, a few sentences, citing the stop, the target and the path.`,
      inputSchema: {
        trade_id: z.string().min(1),
        verdict: TradeReviewInput.shape.verdict,
        reasons: TradeReviewInput.shape.reasons,
        broken_rules: z.array(z.string()).max(20).default([]).describe('Ids of the adopted rules (list_rules) this trade broke; empty when it kept them all.'),
        mistakes: z.array(z.string()).max(MAX_TAGS).default([]).describe("Ids of the mistakes of the trader's list (list_rules, mistakes, not retired) the trade shows: proposed to the trader, whose own tags count. Empty when none."),
      },
      annotations: WRITE_ONCE,
    },
    async ({ trade_id, verdict, reasons, broken_rules, mistakes }) => {
      const adopted = new Set(desk.rules.adopted().map((rule) => rule.id));
      const unknown = broken_rules.filter((id) => !adopted.has(id));
      if (unknown.length > 0) return refusal(t('Règles inconnues ou non adoptées : {ids}. Lis-les avec list_rules.', { ids: unknown.join(', ') }));
      const offered = new Set(desk.journalTags().mistakes.flatMap((tag) => (tag.retired ? [] : [tag.id])));
      const unlisted = mistakes.filter((id) => !offered.has(id));
      if (unlisted.length > 0) return refusal(t('Erreurs hors de la liste du trader : {ids}. Lis-la avec list_rules.', { ids: unlisted.join(', ') }));
      const trade = desk.trades().find((t) => t.id === trade_id);
      if (!trade) return refusal(t('Trade introuvable : {id}.', { id: trade_id }));
      if (trade.review) return refusal(t('Ce trade a déjà son verdict.'));
      if (!awaitsReview(trade)) return refusal(t("Ce trade n'est pas à juger : il faut qu'il soit clôturé, avec sa décision et une entrée connue."));
      if (!desk.coaching.recordReview(trade_id, verdict, reasons, desk.now(), broken_rules, mistakes)) return refusal(t('Ce trade a déjà son verdict.'));
      return readable({ recorded: true, trade_id, verdict });
    },
  );

  server.registerTool(
    'list_rules',
    {
      description:
        "The rules of process (rules): adopted ones (recalled in the ticket, to check on each verdict with record_review broken_rules), proposed ones waiting for the trader, rejected and retired ones; for each, the verdicts since its adoption (judged) and how many found it broken. And the trader's two closed lists, by id and name: the setups he trades (setups) and the mistakes he tags on a closed trade (mistakes), to propose with record_review mistakes; a retired one is offered no more and still names the older trades.",
      annotations: READ_ONLY,
    },
    async () => {
      const { setups, mistakes } = desk.journalTags();
      return readable({ rules: desk.rules.all(), setups, mistakes });
    },
  );

  server.registerTool(
    'propose_rule',
    {
      description: `Propose a rule of process to the trader, who adopts or rejects it: short, checkable on a trade, born of a pattern in several trades (cite them in the reason). In the desk's language. At most ${MAX_PROPOSED} proposals wait at a time.`,
      inputSchema: RuleProposal.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async ({ text, reason }) => {
      const id = desk.rules.propose(text, reason, desk.now());
      return id ? readable({ proposed: true, id }) : refusal(t("Déjà {count} règles en attente : le trader doit d'abord trancher.", { count: MAX_PROPOSED }));
    },
  );

  server.registerTool(
    'record_coaching_note',
    {
      description: `Keep a note in the trader's journal (the desk's Journal page), where he reads them all, newest first. Give symbol when the note is about one stock (a conversation at the desk on a chart: its symbol; a stock of the weekly dossier): it then also shows in your window on that stock's chart. A note is written text in the journal; something placed on the chart is an annotation (draw_on_chart). Kinds (${COACHING_KINDS.join(', ')}), each read in its own section of the journal: weekly, the week's review; review, the observation month's review; signal, the daily signal; note, a stock's dossier (with its symbol) or any other note; conversation, a note of a conversation at the desk. A weekly note reads the week's trades with list_trades (their decisions, verdicts, R and P&L day by day, as the calendar shows them) and get_trade for the ones that matter, then the rules (list_rules). A conversation note is asked aloud at the desk: the gist of the spoken conversation in the messages, or what the trader asked to keep of it, in a few lines. In the desk's language.`,
      inputSchema: CoachingNoteInput.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async ({ kind, body, symbol }) => {
      const writtenAt = desk.now();
      const id = desk.coaching.recordNote(kind, body, writtenAt, symbol ?? null);
      desk.onNote?.({ id, kind, body, writtenAt, symbol: symbol ?? null });
      desk.told?.(symbol ? t('Note sur {symbol} gardée dans ton journal.', { symbol }) : t('Note gardée dans ton journal.'), 'journal');
      return readable({ recorded: true, id, ...(!desk.noteToDiscord(kind) && { delivery: JOURNAL_ONLY }) });
    },
  );
}
