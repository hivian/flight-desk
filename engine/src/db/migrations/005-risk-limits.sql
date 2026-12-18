-- A changed limit is a decision about the desk itself: kept with its reason, never rewritten.
-- The latest row of a kind is its current value; a kind without rows keeps the engine's default.
CREATE TABLE risk_limit_change (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,
  value REAL NOT NULL CHECK (value > 0),
  reason TEXT NOT NULL,
  at INTEGER NOT NULL
);

CREATE TRIGGER risk_limit_change_no_update BEFORE UPDATE ON risk_limit_change
BEGIN SELECT RAISE(ABORT, 'risk_limit_change is insert-only'); END;

CREATE TRIGGER risk_limit_change_no_delete BEFORE DELETE ON risk_limit_change
BEGIN SELECT RAISE(ABORT, 'risk_limit_change is insert-only'); END;
