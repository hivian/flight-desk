import type { BacktestResult, LabBacktest, LabCompanyEvent, LabCurrency, LabDecision, LabEquityPoint, LabBarSource, LabEvent, LabNote, LabNoteKind, LabOrder, LabOrderChange, LabOrderStatus, LabPosition, LabProposal, LabProposalStatus, LabRun, LabRunStatus, LabSetupRule, LabStrategy, LabSymbol, LabTurn, Wake } from '../../../shared/lab.ts';
import type { Bar, Currency, Drawing, FxRates, LimitConfig } from '../../../shared/schemas.ts';
import type { BrokerExecution } from '../broker/gateway.ts';
import type { Db } from '../db/database.ts';

export type LabStore = ReturnType<typeof createLabStore>;
// A run as the table keeps it: its NAV is computed from its positions at the clock, its benchmark and holdout from its
// mode and its start.
export type StoredRun = Omit<LabRun, 'nav' | 'holdout' | 'benchmark' | 'benchmarkNav'>;
// A fill as the ledger wrote it: the broker's shape, for the trades to be matched the same way, plus its leg.
export type LabFill = BrokerExecution & { orderId: string; bracket: string; role: string };

type RunRow = { id: string; name: string; created_at: number; capital: number; base_currency: LabCurrency; fx_json: string; start_time: number; end_time: number | null; clock: number; status: LabRunStatus; turns: number; max_turns: number; limits_json: string; strategy_version: number; cash: number; turn_opened_at: number | null; notice: string | null; blind: number; source_json: string | null; bar_source: LabBarSource; company_events: number };
type OrderRow = { id: string; symbol: string; currency: Currency; side: LabOrder['side']; role: LabOrder['role']; order_type: LabOrder['orderType']; price: number | null; qty: number; bracket: string; status: LabOrderStatus; placed_at: number; filled_at: number | null; decision_json: string | null };
type FillRow = { exec_id: string; order_id: string; bracket: string; role: string; symbol: string; currency: Currency; side: 'BUY' | 'SELL'; qty: number; price: number; at: number; commission: number; fx_to_base: number };
type TurnRow = { n: number; clock_start: number; clock_end: number | null; events_json: string; wake_json: string | null; summary: string | null; opened_at: number; ended_at: number | null };
type DrawingRow = { id: string; symbol: string; tool: string; points_json: string; text: string | null; style_json: string | null; pane: string | null; bracket: string | null };
type SymbolRow = { symbol: string; name: string; currency: Currency; exchange: string; min_tick: number; isin: string | null; harvested_at: number | null; failed: string | null; bars: number; from_time: number | null; to_time: number | null; source: LabBarSource; adjustment: string };
type ProposalRow = { id: string; run_id: string; run_name: string; symbol: string; side: LabProposal['side']; order_type: LabProposal['orderType']; entry: number | null; stop: number; target: number; risk_pct: number; thesis: string; invalidation: string; setup: string; at: number; status: LabProposalStatus };

const runOf = (row: RunRow): StoredRun => ({
  id: row.id,
  name: row.name,
  createdAt: row.created_at,
  capital: row.capital,
  baseCurrency: row.base_currency,
  fxToBase: JSON.parse(row.fx_json) as FxRates,
  startTime: row.start_time,
  endTime: row.end_time,
  clock: row.clock,
  status: row.status,
  turns: row.turns,
  maxTurns: row.max_turns,
  limits: JSON.parse(row.limits_json) as LimitConfig,
  strategyVersion: row.strategy_version,
  cash: row.cash,
  turnOpenedAt: row.turn_opened_at,
  notice: row.notice,
  blind: row.blind === 1,
  source: row.source_json === null ? null : (JSON.parse(row.source_json) as StoredRun['source']),
  barSource: row.bar_source,
  companyEvents: row.company_events === 1,
});

const orderOf = (row: OrderRow): LabOrder => ({
  id: row.id,
  symbol: row.symbol,
  currency: row.currency,
  side: row.side,
  role: row.role,
  orderType: row.order_type,
  price: row.price,
  qty: row.qty,
  bracket: row.bracket,
  status: row.status,
  placedAt: row.placed_at,
  filledAt: row.filled_at,
  decision: row.decision_json === null ? null : (JSON.parse(row.decision_json) as LabDecision),
});

const fillOf = (row: FillRow): LabFill => ({
  execId: row.exec_id,
  permId: 0,
  orderRef: row.bracket,
  orderId: row.order_id,
  bracket: row.bracket,
  role: row.role,
  symbol: row.symbol,
  currency: row.currency,
  side: row.side,
  qty: row.qty,
  price: row.price,
  executedAt: row.at,
  fxToBase: row.fx_to_base,
  commission: row.commission,
});

const turnOf = (row: TurnRow): LabTurn => ({
  n: row.n,
  clockStart: row.clock_start,
  clockEnd: row.clock_end,
  events: JSON.parse(row.events_json) as LabEvent[],
  wake: row.wake_json === null ? null : (JSON.parse(row.wake_json) as Wake),
  summary: row.summary,
  openedAt: row.opened_at,
  endedAt: row.ended_at,
});

const drawingOf = (row: DrawingRow): Drawing => ({
  id: row.id,
  symbol: row.symbol,
  tool: row.tool as Drawing['tool'],
  points: JSON.parse(row.points_json) as Drawing['points'],
  text: row.text,
  ...(row.style_json === null ? {} : { style: JSON.parse(row.style_json) as Drawing['style'] }),
  ...(row.pane === null ? {} : { pane: row.pane }),
});

const proposalOf = (row: ProposalRow): LabProposal => ({ id: row.id, runId: row.run_id, runName: row.run_name, symbol: row.symbol, side: row.side, orderType: row.order_type, entry: row.entry, stop: row.stop, target: row.target, riskPct: row.risk_pct, thesis: row.thesis, invalidation: row.invalidation, setup: row.setup, at: row.at, status: row.status });

// The span of bar times a run lives in: the real history, or the blind one moved decades on.
export type Era = { from: number; to: number };

type RunPatch = Partial<Pick<StoredRun, 'name' | 'clock' | 'status' | 'turns' | 'maxTurns' | 'limits' | 'strategyVersion' | 'cash' | 'turnOpenedAt' | 'notice' | 'endTime'>>;

// One harvest at a time on a lab database, whichever desk asks: the lab is common to the accounts, each desk has its
// harvester, and one may still run when the trader switches account. ponytail: in this process; a second engine on
// the same file is not guarded.
const harvestLocks = new WeakMap<Db, { held: boolean }>();

// The lab's tables: the bars harvested once, and every run with its ledger, its turns, its strategy and its notes.
export function createLabStore(db: Db) {
  const harvestLock = harvestLocks.get(db) ?? { held: false };
  harvestLocks.set(db, harvestLock);
  const upsertSymbol = db.prepare('INSERT INTO lab_symbol (symbol, name, currency, exchange, min_tick, isin) VALUES (@symbol, @name, @currency, @exchange, @minTick, @isin) ON CONFLICT (symbol) DO UPDATE SET name = excluded.name, currency = excluded.currency, exchange = excluded.exchange, min_tick = excluded.min_tick, isin = coalesce(excluded.isin, lab_symbol.isin)');
  const markHarvested = db.prepare('UPDATE lab_symbol SET harvested_at = ?, source = ?, adjustment = ?, failed = NULL WHERE symbol = ?');
  const markFailed = db.prepare('UPDATE lab_symbol SET failed = ? WHERE symbol = ?');
  const setIsin = db.prepare('UPDATE lab_symbol SET isin = ? WHERE symbol = ?');
  const selectSymbols = db.prepare<[], SymbolRow>(
    `SELECT s.*, (SELECT count(*) FROM lab_bar b WHERE b.symbol = s.symbol) AS bars,
            (SELECT min(time) FROM lab_bar b WHERE b.symbol = s.symbol) AS from_time,
            (SELECT max(time) FROM lab_bar b WHERE b.symbol = s.symbol) AS to_time
     FROM lab_symbol s ORDER BY s.symbol`,
  );
  const selectSymbol = db.prepare<[string], SymbolRow>(
    `SELECT s.*, (SELECT count(*) FROM lab_bar b WHERE b.symbol = s.symbol) AS bars,
            (SELECT min(time) FROM lab_bar b WHERE b.symbol = s.symbol) AS from_time,
            (SELECT max(time) FROM lab_bar b WHERE b.symbol = s.symbol) AS to_time
     FROM lab_symbol s WHERE s.symbol = ?`,
  );
  const symbolOf = (row: SymbolRow): LabSymbol => ({ symbol: row.symbol, name: row.name, currency: row.currency, exchange: row.exchange, minTick: row.min_tick, isin: row.isin, bars: row.bars, from: row.from_time, to: row.to_time, harvestedAt: row.harvested_at, failed: row.failed, source: row.source, adjustment: row.adjustment });

  const deleteEvents = db.prepare('DELETE FROM lab_company_event WHERE symbol = ?');
  const insertEvent = db.prepare('INSERT OR REPLACE INTO lab_company_event (symbol, kind, day, amount, known_at) VALUES (@symbol, @kind, @day, @amount, @knownAt)');
  const EVENT = 'SELECT symbol, kind, day, amount, known_at AS knownAt FROM lab_company_event';
  const selectEvents = db.prepare<[string, number], LabCompanyEvent>(`${EVENT} WHERE symbol = ? AND known_at <= ? ORDER BY day`);
  // A company's events read again: each one already there keeps the time it entered the lab, the new ones take `at`
  // (or the time they carry, an alias's copied from its stock's).
  const replaceEvents = db.transaction((symbol: string, events: readonly (Omit<LabCompanyEvent, 'symbol' | 'knownAt'> & { knownAt?: number })[], at: number) => {
    const known = new Map(selectEvents.all(symbol, Number.MAX_SAFE_INTEGER).map((event) => [`${event.kind}|${event.day}`, event.knownAt]));
    deleteEvents.run(symbol);
    for (const event of events) insertEvent.run({ symbol, ...event, knownAt: known.get(`${event.kind}|${event.day}`) ?? event.knownAt ?? at });
  });
  const selectEventsOnDay = db.prepare<[string, string, number], LabCompanyEvent>(`${EVENT} WHERE kind = ? AND day = ? AND known_at <= ?`);
  const selectAnyEvent = db.prepare<[], { found: number }>('SELECT EXISTS (SELECT 1 FROM lab_company_event) AS found');
  const selectNextEvent = db.prepare<[string, string, string, number], LabCompanyEvent>(`${EVENT} WHERE symbol = ? AND kind = ? AND day > ? AND known_at <= ? ORDER BY day LIMIT 1`);

  const insertBar = db.prepare('INSERT OR REPLACE INTO lab_bar (symbol, time, open, high, low, close, volume) VALUES (@symbol, @time, @open, @high, @low, @close, @volume)');
  const insertBars = db.transaction((symbol: string, bars: readonly Bar[]) => {
    for (const bar of bars) insertBar.run({ symbol, ...bar });
  });
  // A stock harvested again from another source: its bars moved to lab_bar_replaced, never lost, then the new ones.
  const archiveBars = db.prepare(
    'INSERT INTO lab_bar_replaced (symbol, source, adjustment, replaced_at, time, open, high, low, close, volume) SELECT b.symbol, s.source, s.adjustment, ?, b.time, b.open, b.high, b.low, b.close, b.volume FROM lab_bar b JOIN lab_symbol s ON s.symbol = b.symbol WHERE b.symbol = ?',
  );
  const deleteBars = db.prepare('DELETE FROM lab_bar WHERE symbol = ?');
  // The bars and the source they come from, written together: no moment where a stock's bars are of one source and its
  // row says another (a run pinned to the old one would read the new bars, and a second replace would archive them
  // under the old name). Bars of the source already there are not archived: they are the same source's.
  const harvestBars = db.transaction((symbol: string, bars: readonly Bar[], { at, source, adjustment, replace }: { at: number; source: LabBarSource; adjustment: string; replace: boolean }) => {
    if (replace) {
      if (selectSourceOf.get(symbol)?.source !== source) archiveBars.run(at, symbol);
      deleteBars.run(symbol);
    }
    insertBars(symbol, bars);
    markHarvested.run(at, source, adjustment, symbol);
  });
  const selectBarsUpTo = db.prepare<[string, number, number], Bar>('SELECT time, open, high, low, close, volume FROM (SELECT * FROM lab_bar WHERE symbol = ? AND time <= ? ORDER BY time DESC LIMIT ?) ORDER BY time');
  const selectBarAt = db.prepare<[string, number], Bar>('SELECT time, open, high, low, close, volume FROM lab_bar WHERE symbol = ? AND time = ?');
  // The sessions of one era: the real history and the blind one live in the same table, decades apart.
  const selectNextTime = db.prepare<[number, number], { time: number | null }>('SELECT min(time) AS time FROM lab_bar WHERE time > ? AND time < ?');
  const selectTimeAtOrBefore = db.prepare<[number, number], { time: number | null }>('SELECT max(time) AS time FROM lab_bar WHERE time <= ? AND time >= ?');
  const selectBarsBetween = db.prepare<[string, number, number], Bar>('SELECT time, open, high, low, close, volume FROM lab_bar WHERE symbol = ? AND time >= ? AND time <= ? ORDER BY time');
  const selectLastClose = db.prepare<[string, number], { close: number }>('SELECT close FROM lab_bar WHERE symbol = ? AND time <= ? ORDER BY time DESC LIMIT 1');
  // A run's bars are those of the source it was created on: the stocks harvested since from another one are read from
  // their archive, the latest copy of that source.
  const selectSourceOf = db.prepare<[string], { source: LabBarSource }>('SELECT source FROM lab_symbol WHERE symbol = ?');
  const selectOtherSources = db.prepare<[LabBarSource], { n: number }>('SELECT count(*) AS n FROM lab_symbol WHERE harvested_at IS NOT NULL AND source <> ?');
  const selectArchivedAt = db.prepare<[string, LabBarSource], { at: number | null }>('SELECT max(replaced_at) AS at FROM lab_bar_replaced WHERE symbol = ? AND source = ?');
  const archived = 'SELECT time, open, high, low, close, volume FROM lab_bar_replaced WHERE symbol = ? AND replaced_at = ?';
  const selectArchivedUpTo = db.prepare<[string, number, number, number], Bar>(`SELECT * FROM (${archived} AND time <= ? ORDER BY time DESC LIMIT ?) ORDER BY time`);
  const selectArchivedAtTime = db.prepare<[string, number, number], Bar>(`${archived} AND time = ?`);
  const selectArchivedBetween = db.prepare<[string, number, number, number], Bar>(`${archived} AND time >= ? AND time <= ? ORDER BY time`);
  const selectArchivedNextTime = db.prepare<[LabBarSource, number, number], { time: number | null }>('SELECT min(time) AS time FROM lab_bar_replaced WHERE source = ? AND time > ? AND time < ?');
  const selectArchivedTimeAtOrBefore = db.prepare<[LabBarSource, number, number], { time: number | null }>('SELECT max(time) AS time FROM lab_bar_replaced WHERE source = ? AND time <= ? AND time >= ?');
  // ponytail: joins the stocks at each step, only while a harvest is half done (some stocks moved, others not).
  const selectLiveNextTime = db.prepare<[LabBarSource, number, number], { time: number | null }>('SELECT min(b.time) AS time FROM lab_bar b JOIN lab_symbol s ON s.symbol = b.symbol WHERE s.source = ? AND b.time > ? AND b.time < ?');
  const selectLiveTimeAtOrBefore = db.prepare<[LabBarSource, number, number], { time: number | null }>('SELECT max(b.time) AS time FROM lab_bar b JOIN lab_symbol s ON s.symbol = b.symbol WHERE s.source = ? AND b.time <= ? AND b.time >= ?');
  const best = (pick: (a: number, b: number) => number, ...times: (number | null | undefined)[]) => {
    const known = times.filter((time): time is number => time != null);
    return known.length === 0 ? null : known.reduce(pick);
  };
  function barsOf(source: LabBarSource) {
    // The copy a stock is read from: the live bars when harvested from this source, else its archive (null: none).
    const archiveOf = (symbol: string): number | null | 'live' => (selectSourceOf.get(symbol)?.source === source ? 'live' : (selectArchivedAt.get(symbol, source)?.at ?? null));
    const mixed = () => (selectOtherSources.get(source)?.n ?? 0) > 0;
    return {
      upTo: (symbol: string, clock: number, count: number): Bar[] => {
        const at = archiveOf(symbol);
        return at === 'live' ? selectBarsUpTo.all(symbol, clock, count) : at === null ? [] : selectArchivedUpTo.all(symbol, at, clock, count);
      },
      at: (symbol: string, time: number): Bar | undefined => {
        const at = archiveOf(symbol);
        return at === 'live' ? selectBarAt.get(symbol, time) : at === null ? undefined : selectArchivedAtTime.get(symbol, at, time);
      },
      nextTime: (era: Era, after: number): number | null =>
        mixed() ? best(Math.min, selectLiveNextTime.get(source, after, era.to)?.time, selectArchivedNextTime.get(source, after, era.to)?.time) : (selectNextTime.get(after, era.to)?.time ?? null),
      timeAtOrBefore: (era: Era, time: number): number | null =>
        mixed() ? best(Math.max, selectLiveTimeAtOrBefore.get(source, time, era.from)?.time, selectArchivedTimeAtOrBefore.get(source, time, era.from)?.time) : (selectTimeAtOrBefore.get(time, era.from)?.time ?? null),
      between: (symbol: string, from: number, to: number): Bar[] => {
        const at = archiveOf(symbol);
        return at === 'live' ? selectBarsBetween.all(symbol, from, to) : at === null ? [] : selectArchivedBetween.all(symbol, at, from, to);
      },
      lastClose: (symbol: string, clock: number): number | null => {
        const at = archiveOf(symbol);
        if (at === 'live') return selectLastClose.get(symbol, clock)?.close ?? null;
        return at === null ? null : (selectArchivedUpTo.all(symbol, at, clock, 1)[0]?.close ?? null);
      },
    };
  }

  const insertRun = db.prepare(
    `INSERT INTO lab_run (id, name, created_at, capital, base_currency, fx_json, start_time, end_time, clock, status, turns, max_turns, limits_json, strategy_version, cash, turn_opened_at, notice, blind, source_json, bar_source, company_events)
     VALUES (@id, @name, @createdAt, @capital, @baseCurrency, @fxJson, @startTime, @endTime, @clock, @status, @turns, @maxTurns, @limitsJson, @strategyVersion, @cash, @turnOpenedAt, @notice, @blindFlag, @sourceJson, @barSource, @eventsFlag)`,
  );
  const selectRun = db.prepare<[string], RunRow>('SELECT * FROM lab_run WHERE id = ?');
  const selectRuns = db.prepare<[], RunRow>('SELECT * FROM lab_run ORDER BY created_at DESC');
  const deleteRun = db.prepare('DELETE FROM lab_run WHERE id = ?');
  const COLUMNS: Record<keyof RunPatch, string> = { name: 'name', clock: 'clock', status: 'status', turns: 'turns', maxTurns: 'max_turns', limits: 'limits_json', strategyVersion: 'strategy_version', cash: 'cash', turnOpenedAt: 'turn_opened_at', notice: 'notice', endTime: 'end_time' };

  const selectPositions = db.prepare<[string], { symbol: string; currency: Currency; qty: number; avg_cost: number }>('SELECT symbol, currency, qty, avg_cost FROM lab_position WHERE run_id = ? ORDER BY symbol');
  const upsertPosition = db.prepare('INSERT INTO lab_position (run_id, symbol, currency, qty, avg_cost) VALUES (@runId, @symbol, @currency, @qty, @avgCost) ON CONFLICT (run_id, symbol) DO UPDATE SET qty = excluded.qty, avg_cost = excluded.avg_cost');
  const deletePosition = db.prepare('DELETE FROM lab_position WHERE run_id = ? AND symbol = ?');

  const insertOrder = db.prepare(
    `INSERT INTO lab_order (id, run_id, symbol, currency, side, role, order_type, price, qty, bracket, status, placed_at, filled_at, decision_json)
     VALUES (@id, @runId, @symbol, @currency, @side, @role, @orderType, @price, @qty, @bracket, @status, @placedAt, @filledAt, @decisionJson)`,
  );
  const selectOrder = db.prepare<[string], OrderRow & { run_id: string }>('SELECT * FROM lab_order WHERE id = ?');
  const selectWorking = db.prepare<[string], OrderRow>("SELECT * FROM lab_order WHERE run_id = ? AND status = 'working' ORDER BY placed_at, id");
  const selectOrders = db.prepare<[string], OrderRow>('SELECT * FROM lab_order WHERE run_id = ? ORDER BY placed_at, id');
  const selectBracket = db.prepare<[string, string], OrderRow>('SELECT * FROM lab_order WHERE run_id = ? AND bracket = ? ORDER BY id');
  const updateOrder = db.prepare('UPDATE lab_order SET status = @status, filled_at = @filledAt, qty = @qty, price = @price WHERE id = @id');
  const cancelOrder = db.prepare("UPDATE lab_order SET status = 'cancelled' WHERE id = ?");
  const fillOrder = db.prepare("UPDATE lab_order SET status = 'filled', filled_at = ? WHERE id = ?");
  const countEntriesOn = db.prepare<[string, number, number], { n: number }>("SELECT count(*) AS n FROM lab_order WHERE run_id = ? AND role = 'entry' AND placed_at >= ? AND placed_at < ?");

  const insertFill = db.prepare(
    `INSERT INTO lab_fill (exec_id, run_id, order_id, bracket, role, symbol, currency, side, qty, price, at, commission, fx_to_base)
     VALUES (@execId, @runId, @orderId, @bracket, @role, @symbol, @currency, @side, @qty, @price, @at, @commission, @fxToBase)`,
  );
  const selectFills = db.prepare<[string], FillRow>('SELECT * FROM lab_fill WHERE run_id = ? ORDER BY at, exec_id');
  const countFills = db.prepare<[string], { n: number }>('SELECT count(*) AS n FROM lab_fill WHERE run_id = ?');

  const insertEquity = db.prepare('INSERT OR REPLACE INTO lab_equity (run_id, time, nav, cash) VALUES (?, ?, ?, ?)');
  const selectEquity = db.prepare<[string], LabEquityPoint>('SELECT time, nav, cash FROM lab_equity WHERE run_id = ? ORDER BY time');
  const selectEquityAt = db.prepare<[string, number], { nav: number }>('SELECT nav FROM lab_equity WHERE run_id = ? AND time <= ? ORDER BY time DESC LIMIT 1');

  const insertStrategy = db.prepare('INSERT INTO lab_strategy (run_id, version, written_at, body, reason, rules_json) VALUES (?, ?, ?, ?, ?, ?)');
  type StrategyRow = { version: number; written_at: number; body: string; reason: string; rules_json: string | null };
  const selectStrategies = db.prepare<[string], StrategyRow>('SELECT version, written_at, body, reason, rules_json FROM lab_strategy WHERE run_id = ? ORDER BY version DESC');
  const strategyOf = (row: StrategyRow): LabStrategy => ({ version: row.version, writtenAt: row.written_at, body: row.body, reason: row.reason, ...(row.rules_json === null ? {} : { rules: JSON.parse(row.rules_json) as LabSetupRule[] }) });

  const insertNote = db.prepare('INSERT INTO lab_note (id, run_id, written_at, kind, body) VALUES (?, ?, ?, ?, ?)');
  // The kinds asked as a JSON list, or null for all of them.
  const selectNotes = db.prepare<[string, string | null, string | null, number], { id: string; written_at: number; kind: LabNoteKind; body: string }>(
    'SELECT id, written_at, kind, body FROM lab_note WHERE run_id = ? AND (? IS NULL OR kind IN (SELECT value FROM json_each(?))) ORDER BY written_at DESC, rowid DESC LIMIT ?',
  );
  const selectNotesAt = db.prepare<[string, number, string], { body: string }>('SELECT body FROM lab_note WHERE run_id = ? AND written_at = ? AND kind = ? ORDER BY rowid');
  const selectLatestNoteOfKind = db.prepare<[string, string], { written_at: number }>('SELECT written_at FROM lab_note WHERE run_id = ? AND kind = ? ORDER BY written_at DESC, rowid DESC LIMIT 1');

  // A turn opened again after one left stuck takes its number: the stuck one never moved the clock.
  const insertTurn = db.prepare('INSERT OR REPLACE INTO lab_turn (run_id, n, clock_start, opened_at) VALUES (?, ?, ?, ?)');
  const endTurn = db.prepare('UPDATE lab_turn SET clock_end = @clockEnd, wake_json = @wakeJson, summary = @summary, ended_at = @endedAt, events_json = @eventsJson WHERE run_id = @runId AND n = @n');
  const selectLatestTurn = db.prepare<[string], TurnRow>('SELECT * FROM lab_turn WHERE run_id = ? ORDER BY n DESC LIMIT 1');
  const selectTurns = db.prepare<[string, number], TurnRow>('SELECT * FROM lab_turn WHERE run_id = ? ORDER BY n DESC LIMIT ?');
  const selectTurnAt = db.prepare<[string, number], TurnRow>('SELECT * FROM lab_turn WHERE run_id = ? AND clock_start = ? ORDER BY n DESC LIMIT 1');

  const insertChange = db.prepare('INSERT INTO lab_order_change (run_id, order_id, at, change, value_before, value_after) VALUES (@runId, @orderId, @at, @change, @before, @after)');
  const selectChanges = db.prepare<[string], { order_id: string; at: number; change: LabOrderChange['change']; value_before: number | null; value_after: number | null }>('SELECT order_id, at, change, value_before, value_after FROM lab_order_change WHERE run_id = ? ORDER BY id');

  const insertDrawing = db.prepare('INSERT INTO lab_drawing (id, run_id, symbol, tool, points_json, text, style_json, pane, at, bracket) VALUES (@id, @runId, @symbol, @tool, @pointsJson, @text, @styleJson, @pane, @at, @bracket)');
  const selectDrawings = db.prepare<[string, string], DrawingRow>('SELECT * FROM lab_drawing WHERE run_id = ? AND symbol = ? ORDER BY at, rowid');
  const selectBracketDrawings = db.prepare<[string, string], DrawingRow>('SELECT * FROM lab_drawing WHERE run_id = ? AND bracket = ? ORDER BY at, rowid');
  const deleteDrawing = db.prepare('DELETE FROM lab_drawing WHERE id = ? AND run_id = ?');
  const deleteBracketDrawings = db.prepare('DELETE FROM lab_drawing WHERE run_id = ? AND bracket = ?');

  const insertBacktest = db.prepare('INSERT INTO lab_backtest (id, run_id, created_at, clock, name, spec_json, result_json) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const selectBacktests = db.prepare<[string, number], { id: string; created_at: number; clock: number; name: string; spec_json: string; result_json: string }>('SELECT * FROM lab_backtest WHERE run_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?');
  const countBacktests = db.prepare<[string], { n: number }>('SELECT count(*) AS n FROM lab_backtest WHERE run_id = ?');

  const insertProposal = db.prepare(
    `INSERT INTO lab_proposal (id, run_id, symbol, side, order_type, entry, stop, target, risk_pct, thesis, invalidation, setup, at, status)
     VALUES (@id, @runId, @symbol, @side, @orderType, @entry, @stop, @target, @riskPct, @thesis, @invalidation, @setup, @at, @status)`,
  );
  const PROPOSAL = 'SELECT p.*, r.name AS run_name FROM lab_proposal p JOIN lab_run r ON r.id = p.run_id';
  const selectProposals = db.prepare<[number], ProposalRow>(`${PROPOSAL} ORDER BY p.at DESC LIMIT ?`);
  const selectRunProposals = db.prepare<[string, number], ProposalRow>(`${PROPOSAL} WHERE p.run_id = ? ORDER BY p.at DESC LIMIT ?`);
  const selectProposal = db.prepare<[string], ProposalRow>(`${PROPOSAL} WHERE p.id = ?`);
  const updateProposal = db.prepare('UPDATE lab_proposal SET status = ? WHERE id = ?');

  return {
    symbols: {
      upsert: (item: { symbol: string; name: string; currency: Currency; exchange: string; minTick: number; isin?: string | null }) => void upsertSymbol.run({ isin: null, ...item }),
      harvested: (symbol: string, at: number, source: LabBarSource, adjustment: string) => void markHarvested.run(at, source, adjustment, symbol),
      failed: (symbol: string, error: string) => void markFailed.run(error, symbol),
      // The ISIN its events were read under: set once they are kept.
      isin: (symbol: string, isin: string) => void setIsin.run(isin, symbol),
      all: (): LabSymbol[] => selectSymbols.all().map(symbolOf),
      get: (symbol: string): LabSymbol | undefined => {
        const row = selectSymbol.get(symbol);
        return row && symbolOf(row);
      },
    },
    // The companies' dated events, kept with the harvest: reports and dividends by day (YYYY-MM-DD). `knownBy`: those the
    // lab had then, a run's creation (all by default).
    events: {
      replace: (symbol: string, events: readonly (Omit<LabCompanyEvent, 'symbol' | 'knownAt'> & { knownAt?: number })[], at: number) => replaceEvents(symbol, events, at),
      of: (symbol: string, knownBy = Number.MAX_SAFE_INTEGER): LabCompanyEvent[] => selectEvents.all(symbol, knownBy),
      onDay: (kind: LabCompanyEvent['kind'], day: string, knownBy: number): LabCompanyEvent[] => selectEventsOnDay.all(kind, day, knownBy),
      nextAfter: (symbol: string, kind: LabCompanyEvent['kind'], day: string, knownBy: number): LabCompanyEvent | undefined => selectNextEvent.get(symbol, kind, day, knownBy),
      any: (): boolean => selectAnyEvent.get()?.found === 1,
    },
    // Held while a harvest writes, by whichever desk started it.
    harvestLock,
    bars: {
      insert: (symbol: string, bars: readonly Bar[]) => insertBars(symbol, bars),
      // A stock's bars harvested, with their source, at once; `replace`: its previous ones archived first.
      harvest: (symbol: string, bars: readonly Bar[], harvest: { at: number; source: LabBarSource; adjustment: string; replace: boolean }) => harvestBars(symbol, bars, harvest),
      // The stock's bars as harvested last, whatever their source.
      between: (symbol: string, from: number, to: number): Bar[] => selectBarsBetween.all(symbol, from, to),
    },
    // The bars as a run reads them, those of its source (the stock's bars at the clock or before, oldest first; the
    // first bar time after a moment over every stock of the era, null at its end; the last one at a moment or before).
    barsOf,
    runs: {
      create: (run: StoredRun) => void insertRun.run({ ...run, fxJson: JSON.stringify(run.fxToBase), limitsJson: JSON.stringify(run.limits), blindFlag: run.blind ? 1 : 0, sourceJson: run.source === null ? null : JSON.stringify(run.source), eventsFlag: run.companyEvents ? 1 : 0 }),
      get: (id: string): StoredRun | undefined => {
        const row = selectRun.get(id);
        return row && runOf(row);
      },
      all: (): StoredRun[] => selectRuns.all().map(runOf),
      update: (id: string, patch: RunPatch) => {
        const entries = Object.entries(patch).filter(([, value]) => value !== undefined) as [keyof RunPatch, unknown][];
        if (entries.length === 0) return;
        const set = entries.map(([key]) => `${COLUMNS[key]} = @${key}`).join(', ');
        const values = Object.fromEntries(entries.map(([key, value]) => [key, key === 'limits' ? JSON.stringify(value) : value]));
        db.prepare(`UPDATE lab_run SET ${set} WHERE id = @id`).run({ ...values, id });
      },
      remove: (id: string) => void deleteRun.run(id),
    },
    positions: {
      of: (runId: string): LabPosition[] => selectPositions.all(runId).map((row) => ({ symbol: row.symbol, currency: row.currency, qty: row.qty, avgCost: row.avg_cost })),
      set: (runId: string, position: LabPosition) => {
        if (position.qty === 0) deletePosition.run(runId, position.symbol);
        else upsertPosition.run({ runId, ...position });
      },
    },
    orders: {
      insert: (runId: string, order: LabOrder) => void insertOrder.run({ ...order, runId, decisionJson: order.decision === null ? null : JSON.stringify(order.decision) }),
      get: (id: string): (LabOrder & { runId: string }) | undefined => {
        const row = selectOrder.get(id);
        return row && { ...orderOf(row), runId: row.run_id };
      },
      working: (runId: string): LabOrder[] => selectWorking.all(runId).map(orderOf),
      all: (runId: string): LabOrder[] => selectOrders.all(runId).map(orderOf),
      bracket: (runId: string, bracket: string): LabOrder[] => selectBracket.all(runId, bracket).map(orderOf),
      update: (order: Pick<LabOrder, 'id' | 'status' | 'filledAt' | 'qty' | 'price'>) => void updateOrder.run(order),
      cancel: (id: string) => void cancelOrder.run(id),
      fill: (id: string, at: number) => void fillOrder.run(at, id),
      entriesBetween: (runId: string, from: number, to: number): number => countEntriesOn.get(runId, from, to)!.n,
    },
    // What Hermes changed of his working orders, in the order he did it.
    changes: {
      record: (runId: string, change: LabOrderChange) => void insertChange.run({ runId, ...change }),
      of: (runId: string): LabOrderChange[] => selectChanges.all(runId).map((row) => ({ orderId: row.order_id, at: row.at, change: row.change, before: row.value_before, after: row.value_after })),
    },
    fills: {
      insert: (runId: string, fill: Omit<LabFill, 'permId' | 'orderRef'>) =>
        void insertFill.run({ execId: fill.execId, runId, orderId: fill.orderId, bracket: fill.bracket, role: fill.role, symbol: fill.symbol, currency: fill.currency, side: fill.side, qty: fill.qty, price: fill.price, at: fill.executedAt, commission: fill.commission ?? 0, fxToBase: fill.fxToBase }),
      of: (runId: string): LabFill[] => selectFills.all(runId).map(fillOf),
      count: (runId: string): number => countFills.get(runId)!.n,
    },
    equity: {
      record: (runId: string, point: LabEquityPoint) => void insertEquity.run(runId, point.time, point.nav, point.cash),
      of: (runId: string): LabEquityPoint[] => selectEquity.all(runId),
      // The NAV at this moment: the last point at or before it.
      navAt: (runId: string, time: number): number | null => selectEquityAt.get(runId, time)?.nav ?? null,
    },
    strategy: {
      write: (runId: string, strategy: LabStrategy) => void insertStrategy.run(runId, strategy.version, strategy.writtenAt, strategy.body, strategy.reason, strategy.rules ? JSON.stringify(strategy.rules) : null),
      all: (runId: string): LabStrategy[] => selectStrategies.all(runId).map(strategyOf),
      latest: (runId: string): LabStrategy | null => {
        const row = selectStrategies.get(runId);
        return row ? strategyOf(row) : null;
      },
    },
    notes: {
      write: (runId: string, note: LabNote) => void insertNote.run(note.id, runId, note.writtenAt, note.kind, note.body),
      // The newest first, of the kinds given or all: a turn's notes would push the reviews and lessons out of a list.
      of: (runId: string, limit: number, kinds?: readonly LabNoteKind[]): LabNote[] => {
        const asked = kinds ? JSON.stringify(kinds) : null;
        return selectNotes.all(runId, asked, asked, limit).map((row) => ({ id: row.id, writtenAt: row.written_at, kind: row.kind, body: row.body }));
      },
      latestOfKind: (runId: string, kind: LabNoteKind): number | null => selectLatestNoteOfKind.get(runId, kind)?.written_at ?? null,
      // The bodies of the notes of a kind written at this clock: the ones of the turn that opened there.
      at: (runId: string, writtenAt: number, kind: LabNoteKind): string[] => selectNotesAt.all(runId, writtenAt, kind).map((row) => row.body),
    },
    turns: {
      open: (runId: string, turn: Pick<LabTurn, 'n' | 'clockStart' | 'openedAt'>) => void insertTurn.run(runId, turn.n, turn.clockStart, turn.openedAt),
      end: (runId: string, n: number, end: Pick<LabTurn, 'clockEnd' | 'wake' | 'summary' | 'endedAt' | 'events'>) =>
        void endTurn.run({ runId, n, clockEnd: end.clockEnd, wakeJson: end.wake === null ? null : JSON.stringify(end.wake), summary: end.summary, endedAt: end.endedAt, eventsJson: JSON.stringify(end.events) }),
      latest: (runId: string): LabTurn | null => {
        const row = selectLatestTurn.get(runId);
        return row ? turnOf(row) : null;
      },
      of: (runId: string, limit: number): LabTurn[] => selectTurns.all(runId, limit).map(turnOf),
      // The turn that opened at this clock: the clock stands still through a turn.
      startedAt: (runId: string, clock: number): LabTurn | null => {
        const row = selectTurnAt.get(runId, clock);
        return row ? turnOf(row) : null;
      },
    },
    drawings: {
      insert: (runId: string, drawing: Drawing, at: number, bracket: string | null = null) => void insertDrawing.run({ id: drawing.id, runId, symbol: drawing.symbol, tool: drawing.tool, pointsJson: JSON.stringify(drawing.points), text: drawing.text, styleJson: drawing.style === undefined ? null : JSON.stringify(drawing.style), pane: drawing.pane ?? null, at, bracket }),
      of: (runId: string, symbol: string): Drawing[] => selectDrawings.all(runId, symbol).map(drawingOf),
      ofBracket: (runId: string, bracket: string): Drawing[] => selectBracketDrawings.all(runId, bracket).map(drawingOf),
      remove: (runId: string, id: string): boolean => deleteDrawing.run(id, runId).changes > 0,
      // The drawings tied to a bracket go with it, once it is closed.
      removeBracket: (runId: string, bracket: string): number => deleteBracketDrawings.run(runId, bracket).changes,
    },
    backtests: {
      insert: (runId: string, backtest: LabBacktest) => void insertBacktest.run(backtest.id, runId, backtest.createdAt, backtest.clock, backtest.name, JSON.stringify(backtest.spec), JSON.stringify(backtest.result)),
      of: (runId: string, limit: number): LabBacktest[] =>
        selectBacktests.all(runId, limit).map((row) => ({ id: row.id, createdAt: row.created_at, clock: row.clock, name: row.name, spec: JSON.parse(row.spec_json) as Record<string, unknown>, result: JSON.parse(row.result_json) as BacktestResult })),
      // Every backtest is a trial: the more were run, the more a good one may owe to luck.
      count: (runId: string): number => countBacktests.get(runId)!.n,
    },
    proposals: {
      insert: (proposal: Omit<LabProposal, 'runName'>) => void insertProposal.run({ ...proposal }),
      all: (limit: number): LabProposal[] => selectProposals.all(limit).map(proposalOf),
      of: (runId: string, limit: number): LabProposal[] => selectRunProposals.all(runId, limit).map(proposalOf),
      get: (id: string): LabProposal | undefined => {
        const row = selectProposal.get(id);
        return row && proposalOf(row);
      },
      setStatus: (id: string, status: LabProposalStatus): boolean => updateProposal.run(status, id).changes > 0,
    },
  };
}
