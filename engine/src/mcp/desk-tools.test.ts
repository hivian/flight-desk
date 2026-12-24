import { describe, expect, it, vi } from 'vitest';
import type { Account, Bar, Limits, ObservationReport, TradeSummary, Watchlist } from '../../../shared/schemas.ts';
import { DAY_MS } from '../../../shared/time.ts';
import type { CoachingStore } from '../coaching/coaching-store.ts';
import type { RulesStore } from '../coaching/rules-store.ts';
import type { JournalReader } from '../trades/journal-reader.ts';
import { registerDeskTools, type DeskReader } from './desk-tools.ts';
import { fakeServer } from './fake-mcp-server.ts';
import { setLanguage } from '../../../shared/i18n.ts';


// 2 Nov 2026, 15:00 UTC: 16:00 in Paris.
const NOW = Date.UTC(2026, 10, 2, 15);
const HOUR = 3_600_000;
const decision = { entry: 150, stop: 148, target: 156 } as unknown as TradeSummary['decision'];
const trade = (patch: Partial<TradeSummary>): TradeSummary => ({
  id: 't',
  symbol: 'AIR',
  currency: 'EUR',
  side: 'LONG',
  openedAt: NOW - 3 * HOUR,
  closedAt: NOW - HOUR,
  qty: 10,
  entryPrice: 150,
  exitPrice: 156,
  pnl: 58,
  commissions: 2,
  r: 2.9,
  decision,
  review: null,
  setup: null,
  mistakes: [],
  ...patch,
});
// Closed and decided, to be judged; closed without a decision (placed elsewhere); judged already; still open.
const judgeable = trade({ id: 'judgeable' });
const elsewhere = trade({ id: 'elsewhere', decision: null, openedAt: NOW - 5 * HOUR, closedAt: NOW - 4 * HOUR, pnl: -20 });
const judged = trade({ id: 'judged', openedAt: NOW - 2 * DAY_MS, closedAt: NOW - 2 * DAY_MS + HOUR, review: { verdict: 'plan_followed', reasons: 'Tenu.', reviewedAt: NOW - DAY_MS, brokenRules: [], mistakes: [] } });
const open = trade({ id: 'open', openedAt: NOW - 30 * 60_000, closedAt: null, exitPrice: null, pnl: null, r: null });
const TRADES = [judgeable, elsewhere, judged, open];

// The trader's lists, each with a tag retired since some trades took it.
const TAGS = {
  setups: [{ id: 'breakout', name: 'Cassure', retired: false }, { id: 'gap', name: 'Gap', retired: true }],
  mistakes: [{ id: 'moved-stop', name: 'Stop déplacé', retired: false }, { id: 'fomo', name: 'FOMO', retired: true }],
};

const account = (mode: Account['mode'] = 'paper') => ({ mode, connected: true, baseCurrency: 'EUR', nav: 100_000, tradesToday: 1, observation: null }) as unknown as Account;
const LIMITS = { TRADE_RISK_PCT: 0.5 } as unknown as Limits;
const journal = (confirmed: boolean): JournalReader => ({
  trades: () => [trade({ id: 'live-1', symbol: 'ANT' })],
  positions: () => ({ confirmed, snapshotAt: confirmed ? NOW - DAY_MS : null, list: [{ symbol: 'ANT', currency: 'USD', side: 'LONG', qty: 37, avgCost: 80.5, openedAt: null, stop: null, target: null }] }),
  lastValue: () => ({ at: NOW - DAY_MS, nav: 27_131 }),
  close: () => undefined,
});

function fakeDesk(patch: Partial<DeskReader> = {}) {
  const recordReview = vi.fn(() => true);
  const recordNote = vi.fn(() => 7);
  const propose = vi.fn((): string | null => 'rule-1');
  const alerts = [
    { message: 'Réserve de marge basse', sentAt: NOW - HOUR },
    { message: 'Perte du jour', sentAt: NOW - 10 * DAY_MS },
  ];
  const desk: DeskReader = {
    trades: () => TRADES,
    account: () => account(),
    liveJournal: null,
    limits: () => LIMITS,
    bars: async () => [],
    alertsSince: (since) => alerts.filter((a) => a.sentAt >= since),
    coaching: { notes: (limit: number) => [{ id: 1, kind: 'note', body: 'Trop de trades.', writtenAt: NOW - DAY_MS }].slice(0, limit), recordReview, recordNote } as unknown as CoachingStore,
    rules: { adopted: () => [{ id: 'r-adopted' }], all: () => [{ id: 'r-adopted', status: 'adopted' }], propose } as unknown as RulesStore,
    journalTags: () => TAGS,
    observation: () => ({ active: null, last: null, report: null }),
    company: async (symbol) => (symbol === 'AIR' ? ({ name: 'Airbus SE' } as never) : null),
    marketContext: async () => null,
    discreet: () => false,
    watchlists: (): Watchlist[] => [{ id: 'w1', name: 'Tech', symbols: ['NVDA', 'AMD'], rows: [{ kind: 'symbol', symbol: 'NVDA' }, { kind: 'section', id: 's', title: 'Puces' }, { kind: 'symbol', symbol: 'AMD' }] }],
    noteToDiscord: () => true,
    scan: async () => [{ rank: 1, symbol: 'SMCI', name: 'SUPER MICRO COMPUTER INC', currency: 'USD', exchange: 'NASDAQ' }],
    now: () => NOW,
    ...patch,
  };
  const { server, call, rejects, tools } = fakeServer();
  registerDeskTools(server, desk);
  return { call, rejects, tools, recordReview, recordNote, propose };
}

describe('get_market_context', () => {
  it("gives the broker's context, says when the desk has none, and turns a failure into a refusal", async () => {
    const context = { symbol: 'NVDA', shortable: true };
    expect(await fakeDesk({ marketContext: async () => context as never }).call('get_market_context', { symbol: 'NVDA' })).toEqual(context);
    expect(await fakeDesk().call('get_market_context', { symbol: 'TTE' })).toEqual({ symbol: 'TTE', context: null, note: expect.stringContaining('No market context') });
    expect(await fakeDesk({ marketContext: async () => Promise.reject(new Error('IBKR 162')) }).call('get_market_context', { symbol: 'TTE' })).toEqual({ error: 'IBKR 162' });
    // A failure that is no Error is said as it is.
    expect(await fakeDesk({ marketContext: async () => Promise.reject('timeout') }).call('get_market_context', { symbol: 'TTE' })).toEqual({ error: 'timeout' });
  });
});

describe('run_scanner', () => {
  it("gives the scan's rows, and IBKR's refusal as an error", async () => {
    const asked: string[] = [];
    const desk = fakeDesk({ scan: async (code, market) => (asked.push(`${code}|${market}`), [{ rank: 1, symbol: 'SMCI', name: 'SUPER MICRO COMPUTER INC', currency: 'USD', exchange: 'NASDAQ' }]) });
    expect(await desk.call('run_scanner', { scan: 'TOP_PERC_GAIN', market: 'US' })).toEqual({ scan: 'TOP_PERC_GAIN', market: 'US', rows: [{ rank: 1, symbol: 'SMCI', name: 'SUPER MICRO COMPUTER INC', currency: 'USD', exchange: 'NASDAQ' }] });
    expect(asked).toEqual(['TOP_PERC_GAIN|US']);
    const refused = fakeDesk({ scan: async () => Promise.reject(new Error('IBKR refuse ce scan')) });
    expect(await refused.call('run_scanner', { scan: 'MOST_ACTIVE', market: 'HK' })).toEqual({ error: 'IBKR refuse ce scan' });
    refused.rejects('run_scanner', { scan: 'MOST_ACTIVE', market: 'TOKYO' });
  });
});

describe('list_trades', () => {
  it('lists the closed trades by default, the open ones or all on request, newest kept in the desk’s order', async () => {
    const { call } = fakeDesk();
    const ids = async (args: Record<string, unknown> = {}) => ((await call('list_trades', args)) as { trades: { id: string }[] }).trades.map((t) => t.id);
    expect(await ids()).toEqual(['judgeable', 'elsewhere', 'judged']);
    expect(await ids({ status: 'open' })).toEqual(['open']);
    expect(await ids({ status: 'all' })).toEqual(['judgeable', 'elsewhere', 'judged', 'open']);
    expect(await ids({ unreviewed_only: true })).toEqual(['judgeable']);
    expect(await ids({ limit: 1 })).toEqual(['judgeable']);
  });

  it('counts a day from midnight in Paris, and writes the times in Paris', async () => {
    const { call } = fakeDesk();
    const listed = (await call('list_trades', { status: 'all', since: '2026-11-02' })) as { baseCurrency: string; trades: { id: string; openedAt: string }[] };
    expect(listed.baseCurrency).toBe('EUR');
    // The trade judged opened two days ago: out.
    expect(listed.trades.map((t) => t.id)).toEqual(['judgeable', 'elsewhere', 'open']);
    expect(listed.trades[0]!.openedAt).toBe('2026-11-02 13:00');
    // Opened at 23:30 UTC the day before: already 2 Nov in Paris.
    const night = fakeDesk({ trades: () => [trade({ id: 'night', openedAt: Date.UTC(2026, 10, 1, 23, 30) }), trade({ id: 'evening', openedAt: Date.UTC(2026, 10, 1, 22, 30) })] });
    expect(((await night.call('list_trades', { since: '2026-11-02' })) as { trades: { id: string }[] }).trades.map((t) => t.id)).toEqual(['night']);
  });

  it('reads the live journal when asked while on another account, the desk itself when on the live one, and refuses without a journal', async () => {
    expect(await fakeDesk().call('list_trades', { account: 'live' })).toEqual({ error: expect.stringContaining('compte réel') });
    const withJournal = fakeDesk({ liveJournal: journal(true) });
    expect(((await withJournal.call('list_trades', { account: 'live' })) as { trades: { id: string }[] }).trades.map((t) => t.id)).toEqual(['live-1']);
    const onLive = fakeDesk({ account: () => account('live') });
    expect(((await onLive.call('list_trades', { account: 'live' })) as { trades: { id: string }[] }).trades.map((t) => t.id)).toEqual(['judgeable', 'elsewhere', 'judged']);
  });

  it('names the setup and the mistakes as the trader does, a retired setup still on the trades that carry it', async () => {
    const tagged = trade({ id: 'tagged', decision: { ...decision!, setup: 'gap' }, setup: 'gap', mistakes: ['moved-stop', 'fomo'], review: { verdict: 'early_exit', reasons: 'Sorti avant.', reviewedAt: NOW, brokenRules: [], mistakes: ['moved-stop'] } });
    const { call } = fakeDesk({ trades: () => [tagged, trade({ id: 'bare' })] });
    const [first, second] = ((await call('list_trades')) as { trades: TradeSummary[] }).trades;
    expect(first).toMatchObject({ setup: 'Gap', mistakes: ['Stop déplacé', 'FOMO'], decision: { setup: 'Gap', stop: 148 }, review: { mistakes: ['Stop déplacé'] } });
    expect(second).toMatchObject({ setup: null, mistakes: [] });
    expect(await call('get_trade', { trade_id: 'tagged' })).toMatchObject({ setup: 'Gap', mistakes: ['Stop déplacé', 'FOMO'] });
  });

  it('refuses a limit out of bounds or a day not written as one', () => {
    const { rejects } = fakeDesk();
    rejects('list_trades', { limit: 0 });
    rejects('list_trades', { limit: 201 });
    rejects('list_trades', { since: '2 novembre' });
    rejects('list_trades', { status: 'pending' });
  });
});

describe('get_behaviour', () => {
  it('reads the closed trades of the last days with a result, never an open one or an older one', async () => {
    const { call } = fakeDesk();
    const month = (await call('get_behaviour')) as { lastDays: number; closedTrades: number; baseCurrency: string; holds: { trades: number }[] };
    expect(month).toMatchObject({ lastDays: 30, baseCurrency: 'EUR', closedTrades: 3 });
    expect(month.holds.reduce((sum, cut) => sum + cut.trades, 0)).toBe(3);
    const today = (await call('get_behaviour', { days: 1 })) as { closedTrades: number };
    expect(today.closedTrades).toBe(2);
    const noResult = fakeDesk({ trades: () => [trade({ pnl: null })] });
    expect(((await noResult.call('get_behaviour')) as { closedTrades: number }).closedTrades).toBe(0);
  });

  it('refuses more than a year or less than a day', () => {
    const { rejects } = fakeDesk();
    rejects('get_behaviour', { days: 0 });
    rejects('get_behaviour', { days: 367 });
    rejects('get_behaviour', { days: 1.5 });
  });
});

describe('get_trade', () => {
  const bar = (time: number): Bar => ({ time, open: 150, high: 151, low: 149, close: 150, volume: 1000 });

  it('gives the trade with the bars around it, and says when the broker has none', async () => {
    const bars = vi.fn(async (_symbol: string, _period: string, to: number) => [bar(NOW - 10 * HOUR), bar(NOW - 2 * HOUR), bar(to + HOUR)]);
    const found = (await fakeDesk({ bars }).call('get_trade', { trade_id: 'judgeable' })) as { id: string; baseCurrency: string; pricePath: { period: string; bars: unknown[]; error?: string } };
    expect(found).toMatchObject({ id: 'judgeable', baseCurrency: 'EUR' });
    // A two-hour trade: five-minute bars, those within an hour of it only.
    expect(found.pricePath.period).toBe('5m');
    expect(found.pricePath.bars).toHaveLength(1);
    expect(found.pricePath.error).toBeUndefined();
    const empty = (await fakeDesk().call('get_trade', { trade_id: 'judgeable' })) as { pricePath: { bars: unknown[]; error: string } };
    expect(empty.pricePath).toMatchObject({ bars: [], error: expect.stringContaining('Aucune bougie') });
  });

  it('keeps the trade when the bars fail, with the failure, and refuses an unknown id', async () => {
    const failing = fakeDesk({ bars: async () => Promise.reject(new Error('162 no data')) });
    expect(((await failing.call('get_trade', { trade_id: 'open' })) as { pricePath: { error: string } }).pricePath.error).toContain('162 no data');
    expect(await fakeDesk().call('get_trade', { trade_id: 'nope' })).toEqual({ error: 'Trade introuvable : nope.' });
    fakeDesk().rejects('get_trade', { trade_id: '' });
  });
});

describe('get_company and list_watchlists', () => {
  it('reads the company by its ticker as Hermes types it, and the lists without their sections', async () => {
    const { call, rejects } = fakeDesk();
    expect(await call('get_company', { symbol: ' air ' })).toEqual({ name: 'Airbus SE' });
    expect(await call('get_company', { symbol: 'TTE' })).toBeNull();
    rejects('get_company', { symbol: '' });
    rejects('get_company', { symbol: 'A'.repeat(21) });
    expect(await call('list_watchlists')).toEqual([{ id: 'w1', name: 'Tech', symbols: ['NVDA', 'AMD'] }]);
  });
});

describe('get_account', () => {
  it('gives the account open with its limits, the same when asked the live one while on it', async () => {
    expect(await fakeDesk().call('get_account')).toEqual({ language: 'fr', usMarket: expect.objectContaining({ open: expect.any(Boolean), sessions: expect.any(Array) }), account: expect.objectContaining({ mode: 'paper' }), limits: LIMITS });
    expect(await fakeDesk({ account: () => account('live') }).call('get_account', { account: 'live' })).toEqual({ language: 'fr', usMarket: expect.objectContaining({ open: expect.any(Boolean), sessions: expect.any(Array) }), account: expect.objectContaining({ mode: 'live' }), limits: LIMITS });
    fakeDesk().rejects('get_account', { account: 'sim' });
  });

  it('reads the real account from its journal while on another, confirmed by a snapshot or guessed from the fills', async () => {
    expect(await fakeDesk().call('get_account', { account: 'live' })).toEqual({ error: expect.stringContaining('compte réel') });
    const confirmed = (await fakeDesk({ liveJournal: journal(true) }).call('get_account', { account: 'live' })) as Record<string, unknown>;
    expect(confirmed).toMatchObject({ source: 'journal', mode: 'live', positionsConfirmed: true, lastValue: { nav: 27_131 }, positions: [{ symbol: 'ANT', qty: 37 }], limits: LIMITS });
    expect(confirmed.note).toContain('compte paper');
    expect(confirmed.note).toContain('instantané de sa dernière session');
    const guessed = (await fakeDesk({ liveJournal: journal(false) }).call('get_account', { account: 'live' })) as Record<string, unknown>;
    expect(guessed).toMatchObject({ positionsConfirmed: false, snapshotAt: null });
    expect(guessed.note).toContain('non confirmées');
  });

  // The daily signal went out in French on an English desk: Hermes shows his model the tools' answers, not the server's instructions.
  it('names the language to write to the trader in, on the account open and on the journal', async () => {
    setLanguage('en');
    try {
      expect(await fakeDesk().call('get_account')).toMatchObject({ language: 'en' });
      expect(await fakeDesk({ liveJournal: journal(true) }).call('get_account', { account: 'live' })).toMatchObject({ language: 'en', source: 'journal' });
    } finally {
      setLanguage('fr');
    }
  });

  it('writes the journal snapshot’s time as a Paris date, like every other timestamp', async () => {
    const body = JSON.stringify(await fakeDesk({ liveJournal: journal(true) }).call('get_account', { account: 'live' }));
    expect(body).toContain('"snapshotAt":"2026-11-01 16:00"');
    expect(body).not.toContain(String(NOW - DAY_MS));
  });
});

describe('get_observation_report', () => {
  it('says there is no window, or gives the window and the report with their days in Paris', async () => {
    expect(await fakeDesk().call('get_observation_report')).toEqual({ active: false, window: null, report: null });
    const window = { since: NOW - 10 * DAY_MS, until: NOW + 20 * DAY_MS };
    const report: ObservationReport = {
      window, day: 10, days: 30, orders: 4, ordersBreaching: 1, breaches: [{ kind: 'TRADE_RISK_PCT', orders: 1, worst: 0.8, limit: 0.5 }], riskPerTrade: { average: 0.4, max: 0.8 }, busiestDay: 2, stopMoves: 1, stopCancels: 0,
      trades: { closed: 3, wins: 2, losses: 1, pnl: 120, averageR: 1.2, worstR: -1 }, undecided: 1,
      limitChanges: [{ kind: 'TRADE_RISK_PCT', value: 0.75, reason: 'Essai', at: NOW - 5 * DAY_MS } as ObservationReport['limitChanges'][number]],
    };
    const during = fakeDesk({ observation: () => ({ active: window, last: window, report }) });
    expect(await during.call('get_observation_report')).toEqual({
      active: true,
      // 23 October is still on summer time: an hour later on the clock than November's dates.
      window: { since: '2026-10-23 17:00', until: '2026-11-22 16:00' },
      report: expect.objectContaining({ orders: 4, window: { since: '2026-10-23 17:00', until: '2026-11-22 16:00' }, limitChanges: [expect.objectContaining({ at: '2026-10-28 16:00' })] }),
    });
    // Over: the last window stays readable, the report with it.
    expect(await fakeDesk({ observation: () => ({ active: null, last: window, report }) }).call('get_observation_report')).toMatchObject({ active: false, window: { since: '2026-10-23 17:00' } });
  });
});

describe('list_alerts and list_coaching_notes', () => {
  it('lists the alerts of the last week by default, fewer days on request, and the notes to the limit', async () => {
    const { call, rejects } = fakeDesk();
    expect(await call('list_alerts')).toEqual([{ message: 'Réserve de marge basse', sentAt: '2026-11-02 15:00' }]);
    expect(await call('list_alerts', { days: 90 })).toHaveLength(2);
    expect(await call('list_alerts', { days: 1 })).toHaveLength(1);
    rejects('list_alerts', { days: 91 });
    rejects('list_alerts', { days: 0 });
    expect(await call('list_coaching_notes')).toEqual([{ id: 1, kind: 'note', body: 'Trop de trades.', writtenAt: '2026-11-01 16:00' }]);
    expect(await call('list_coaching_notes', { limit: 0 }).catch((e: Error) => e)).toBeInstanceOf(Error);
  });
});

describe('record_review', () => {
  const review = { trade_id: 'judgeable', verdict: 'plan_followed', reasons: 'Sortie à l’objectif, stop tenu.' };

  it('records one verdict on a trade to be judged, with the adopted rules it broke', async () => {
    const { call, recordReview } = fakeDesk();
    expect(await call('record_review', { ...review, broken_rules: ['r-adopted'] })).toEqual({ recorded: true, trade_id: 'judgeable', verdict: 'plan_followed' });
    expect(recordReview).toHaveBeenCalledWith('judgeable', 'plan_followed', review.reasons, NOW, ['r-adopted'], []);
    expect(await call('record_review', review)).toEqual({ recorded: true, trade_id: 'judgeable', verdict: 'plan_followed' });
    expect(recordReview).toHaveBeenLastCalledWith('judgeable', 'plan_followed', review.reasons, NOW, [], []);
  });

  it('proposes mistakes of the trader’s list with the verdict, never one retired or outside it', async () => {
    const { call, recordReview } = fakeDesk();
    expect(await call('record_review', { ...review, mistakes: ['moved-stop'] })).toEqual({ recorded: true, trade_id: 'judgeable', verdict: 'plan_followed' });
    expect(recordReview).toHaveBeenLastCalledWith('judgeable', 'plan_followed', review.reasons, NOW, [], ['moved-stop']);
    expect(await call('record_review', { ...review, mistakes: ['fomo', 'ghost', 'moved-stop'] })).toEqual({ error: 'Erreurs hors de la liste du trader : fomo, ghost. Lis-la avec list_rules.' });
    expect(recordReview).toHaveBeenCalledTimes(1);
  });

  it('refuses a rule not adopted before anything else, an unknown trade, one judged, one open or placed elsewhere', async () => {
    const { call, recordReview } = fakeDesk();
    expect(await call('record_review', { ...review, trade_id: 'nope', broken_rules: ['ghost', 'r-adopted', 'other'] })).toEqual({ error: 'Règles inconnues ou non adoptées : ghost, other. Lis-les avec list_rules.' });
    expect(await call('record_review', { ...review, trade_id: 'nope' })).toEqual({ error: 'Trade introuvable : nope.' });
    expect(await call('record_review', { ...review, trade_id: 'judged' })).toEqual({ error: 'Ce trade a déjà son verdict.' });
    expect(await call('record_review', { ...review, trade_id: 'open' })).toEqual({ error: expect.stringContaining("n'est pas à juger") });
    expect(await call('record_review', { ...review, trade_id: 'elsewhere' })).toEqual({ error: expect.stringContaining("n'est pas à juger") });
    expect(recordReview).not.toHaveBeenCalled();
  });

  it('refuses when the store already holds a verdict written meanwhile', async () => {
    const { call, recordReview } = fakeDesk();
    recordReview.mockReturnValueOnce(false);
    expect(await call('record_review', review)).toEqual({ error: 'Ce trade a déjà son verdict.' });
  });

  it('refuses a verdict it does not know, reasons too short, or too many rules', () => {
    const { rejects } = fakeDesk();
    rejects('record_review', { ...review, verdict: 'good_trade' });
    rejects('record_review', { ...review, reasons: 'ok' });
    rejects('record_review', { ...review, broken_rules: Array.from({ length: 21 }, (_, i) => `r${i}`) });
  });
});

describe('the rules and the notes', () => {
  it('lists the rules, proposes one while the trader has room to decide, and refuses past five waiting', async () => {
    const { call, propose } = fakeDesk();
    expect(await call('list_rules')).toEqual({ rules: [{ id: 'r-adopted', status: 'adopted' }], ...TAGS });
    const proposal = { text: 'Stop posé avant d’envoyer.', reason: 'Deux trades sans stop la semaine passée.' };
    expect(await call('propose_rule', proposal)).toEqual({ proposed: true, id: 'rule-1' });
    expect(propose).toHaveBeenCalledWith(proposal.text, proposal.reason, NOW);
    propose.mockReturnValueOnce(null);
    expect(await call('propose_rule', proposal)).toEqual({ error: "Déjà 5 règles en attente : le trader doit d'abord trancher." });
    fakeDesk().rejects('propose_rule', { text: 'x', reason: 'why not' });
  });

  it('keeps a conversation note with its stock, tells the page talking with Hermes where it went, and every page the note', async () => {
    const told = vi.fn();
    const onNote = vi.fn();
    const { call, recordNote } = fakeDesk({ told, onNote });
    await call('record_coaching_note', { kind: 'conversation', body: 'BTC.USD, 1W : neutre, on attend.', symbol: 'btc.usd' });
    expect(recordNote).toHaveBeenCalledWith('conversation', 'BTC.USD, 1W : neutre, on attend.', NOW, 'BTC.USD');
    expect(told).toHaveBeenCalledWith('Note sur BTC.USD gardée dans ton journal.', 'journal');
    expect(onNote).toHaveBeenCalledWith({ id: 7, kind: 'conversation', body: 'BTC.USD, 1W : neutre, on attend.', writtenAt: NOW, symbol: 'BTC.USD' });
  });

  it('keeps a coaching note of a known kind at the desk’s clock', async () => {
    const { call, recordNote, rejects } = fakeDesk();
    expect(await call('record_coaching_note', { kind: 'weekly', body: 'Semaine calme, deux trades tenus.' })).toEqual({ recorded: true, id: 7 });
    expect(recordNote).toHaveBeenCalledWith('weekly', 'Semaine calme, deux trades tenus.', NOW, null);
    await call('record_coaching_note', { kind: 'signal', body: 'Signal du jour, 18 décembre 2026 : SYM.', symbol: 'SYM' });
    expect(recordNote).toHaveBeenCalledWith('signal', 'Signal du jour, 18 décembre 2026 : SYM.', NOW, 'SYM');
    await call('record_coaching_note', { kind: 'review', body: "Bilan de la période d'observation." });
    expect(recordNote).toHaveBeenCalledWith('review', "Bilan de la période d'observation.", NOW, null);
    // Kept off Discord by the trader: the job that wrote it posts nothing.
    const quiet = fakeDesk({ noteToDiscord: (kind) => kind !== 'signal' });
    expect(await quiet.call('record_coaching_note', { kind: 'signal', body: 'Signal du jour : SYM.' })).toEqual({ recorded: true, id: 7, delivery: expect.stringContaining('[SILENT]') });
    expect(await quiet.call('record_coaching_note', { kind: 'weekly', body: 'Semaine calme.' })).toEqual({ recorded: true, id: 7 });
    rejects('record_coaching_note', { kind: 'daily', body: 'Semaine calme.' });
    rejects('record_coaching_note', { kind: 'note', body: '' });
  });
});

describe('the tools as a whole', () => {
  it('offers no order tool, and marks the readers read-only', () => {
    const { tools } = fakeDesk();
    const names = [...tools.keys()];
    expect(names.filter((name) => /order|cancel|place/.test(name))).toEqual([]);
    const annotations = (name: string) => (tools.get(name)!.config as { annotations: { readOnlyHint: boolean } }).annotations;
    for (const name of ['list_trades', 'get_trade', 'get_account', 'list_alerts', 'list_rules', 'list_watchlists']) expect(annotations(name).readOnlyHint).toBe(true);
    for (const name of ['record_review', 'propose_rule', 'record_coaching_note']) expect(annotations(name).readOnlyHint).toBe(false);
  });
});

describe('discreet mode', () => {
  const discreetDesk = () =>
    fakeDesk({
      discreet: () => true,
      account: () => ({ ...account(), fxToBase: { EUR: 1, USD: 0.9, HKD: 0.1 }, positions: [{ symbol: 'AIR', currency: 'EUR', qty: 10, avgCost: 150, marketPrice: 160, tracked: true }], orders: [] }) as unknown as Account,
      alertsSince: () => [{ message: 'Perte du jour : -1 234 €', sentAt: NOW - HOUR }],
    });

  it('gives the account, the trades, the habits and the alerts without an amount nor a quantity', async () => {
    const { call } = discreetDesk();
    const shown = await call('get_account');
    expect(shown.note).toContain('Discreet');
    expect(shown.account).not.toHaveProperty('nav');
    expect((shown.account as { positions: unknown[] }).positions[0]).toMatchObject({ symbol: 'AIR', side: 'LONG', weightPct: 1.6, pnlPct: 6.67 });
    const { trades, note } = (await call('list_trades', { status: 'all' })) as { trades: Record<string, unknown>[]; note: string };
    expect(note).toContain('Discreet');
    expect(trades.length).toBeGreaterThan(0);
    for (const trade of trades) expect(trade).not.toHaveProperty('qty');
    expect(trades.some((trade) => typeof trade.pnlPct === 'number')).toBe(true);
    const habits = await call('get_behaviour');
    expect(habits.discreet).toBe(true);
    expect((habits.holds as Record<string, unknown>[])[0]).not.toHaveProperty('pnl');
    expect(await call('list_alerts')).toEqual([{ message: 'Perte du jour : [montant]', sentAt: expect.any(String) }]);
  });
});
