CREATE TABLE trade_decision (
  client_order_id TEXT PRIMARY KEY,
  mode TEXT NOT NULL CHECK (mode IN ('paper', 'live')),
  request_json TEXT NOT NULL CHECK (json_valid(request_json)),
  checks_json TEXT NOT NULL CHECK (json_valid(checks_json)),
  submitted_at INTEGER NOT NULL
);

CREATE INDEX trade_decision_by_time ON trade_decision (submitted_at);

CREATE TABLE order_outcome (
  id INTEGER PRIMARY KEY,
  client_order_id TEXT NOT NULL REFERENCES trade_decision (client_order_id),
  status TEXT NOT NULL CHECK (status IN ('placed', 'failed')),
  broker_order_id TEXT,
  error TEXT,
  at INTEGER NOT NULL
);

CREATE INDEX order_outcome_by_decision ON order_outcome (client_order_id);

CREATE TRIGGER trade_decision_no_update BEFORE UPDATE ON trade_decision
BEGIN SELECT RAISE(ABORT, 'trade_decision is insert-only'); END;

CREATE TRIGGER trade_decision_no_delete BEFORE DELETE ON trade_decision
BEGIN SELECT RAISE(ABORT, 'trade_decision is insert-only'); END;

CREATE TRIGGER order_outcome_no_update BEFORE UPDATE ON order_outcome
BEGIN SELECT RAISE(ABORT, 'order_outcome is insert-only'); END;

CREATE TRIGGER order_outcome_no_delete BEFORE DELETE ON order_outcome
BEGIN SELECT RAISE(ABORT, 'order_outcome is insert-only'); END;
