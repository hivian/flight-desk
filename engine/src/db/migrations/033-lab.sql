-- The lab: the real daily bars harvested once, and the runs where Hermes trades alone on them, on a ledger of its own.
CREATE TABLE lab_symbol (
  symbol TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  currency TEXT NOT NULL,
  exchange TEXT NOT NULL,
  min_tick REAL NOT NULL,
  harvested_at INTEGER,
  failed TEXT
);

CREATE TABLE lab_bar (
  symbol TEXT NOT NULL,
  time INTEGER NOT NULL,
  open REAL NOT NULL,
  high REAL NOT NULL,
  low REAL NOT NULL,
  close REAL NOT NULL,
  volume REAL NOT NULL,
  PRIMARY KEY (symbol, time)
) WITHOUT ROWID;

CREATE TABLE lab_run (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  capital REAL NOT NULL,
  base_currency TEXT NOT NULL,
  fx_json TEXT NOT NULL CHECK (json_valid(fx_json)),
  start_time INTEGER NOT NULL,
  clock INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ready', 'playing', 'paused', 'done', 'stuck')),
  turns INTEGER NOT NULL DEFAULT 0,
  max_turns INTEGER NOT NULL,
  limits_json TEXT NOT NULL CHECK (json_valid(limits_json)),
  strategy_version INTEGER NOT NULL DEFAULT 0,
  cash REAL NOT NULL,
  turn_opened_at INTEGER,
  notice TEXT
);

CREATE TABLE lab_position (
  run_id TEXT NOT NULL REFERENCES lab_run (id) ON DELETE CASCADE,
  symbol TEXT NOT NULL,
  currency TEXT NOT NULL,
  qty REAL NOT NULL,
  avg_cost REAL NOT NULL,
  PRIMARY KEY (run_id, symbol)
);

CREATE TABLE lab_order (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES lab_run (id) ON DELETE CASCADE,
  symbol TEXT NOT NULL,
  currency TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('LONG', 'SHORT')),
  role TEXT NOT NULL CHECK (role IN ('entry', 'stop', 'target')),
  order_type TEXT NOT NULL CHECK (order_type IN ('MKT', 'LMT', 'STP')),
  price REAL,
  qty REAL NOT NULL,
  bracket TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('working', 'filled', 'cancelled')),
  placed_at INTEGER NOT NULL,
  filled_at INTEGER,
  decision_json TEXT CHECK (decision_json IS NULL OR json_valid(decision_json))
);
CREATE INDEX lab_order_by_run ON lab_order (run_id, status);

CREATE TABLE lab_fill (
  exec_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES lab_run (id) ON DELETE CASCADE,
  order_id TEXT NOT NULL,
  bracket TEXT NOT NULL,
  role TEXT NOT NULL,
  symbol TEXT NOT NULL,
  currency TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('BUY', 'SELL')),
  qty REAL NOT NULL,
  price REAL NOT NULL,
  at INTEGER NOT NULL,
  commission REAL NOT NULL,
  fx_to_base REAL NOT NULL
);
CREATE INDEX lab_fill_by_run ON lab_fill (run_id, at);

CREATE TABLE lab_equity (
  run_id TEXT NOT NULL REFERENCES lab_run (id) ON DELETE CASCADE,
  time INTEGER NOT NULL,
  nav REAL NOT NULL,
  cash REAL NOT NULL,
  PRIMARY KEY (run_id, time)
) WITHOUT ROWID;

CREATE TABLE lab_strategy (
  run_id TEXT NOT NULL REFERENCES lab_run (id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  written_at INTEGER NOT NULL,
  body TEXT NOT NULL,
  reason TEXT NOT NULL,
  PRIMARY KEY (run_id, version)
);

CREATE TABLE lab_note (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES lab_run (id) ON DELETE CASCADE,
  written_at INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('turn', 'review', 'lesson')),
  body TEXT NOT NULL
);
CREATE INDEX lab_note_by_run ON lab_note (run_id, written_at);

CREATE TABLE lab_turn (
  run_id TEXT NOT NULL REFERENCES lab_run (id) ON DELETE CASCADE,
  n INTEGER NOT NULL,
  clock_start INTEGER NOT NULL,
  clock_end INTEGER,
  events_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(events_json)),
  wake_json TEXT CHECK (wake_json IS NULL OR json_valid(wake_json)),
  summary TEXT,
  opened_at INTEGER NOT NULL,
  ended_at INTEGER,
  PRIMARY KEY (run_id, n)
);

CREATE TABLE lab_drawing (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES lab_run (id) ON DELETE CASCADE,
  symbol TEXT NOT NULL,
  tool TEXT NOT NULL,
  points_json TEXT NOT NULL CHECK (json_valid(points_json)),
  text TEXT,
  style_json TEXT CHECK (style_json IS NULL OR json_valid(style_json)),
  pane TEXT,
  at INTEGER NOT NULL
);
CREATE INDEX lab_drawing_by_run ON lab_drawing (run_id, symbol);
