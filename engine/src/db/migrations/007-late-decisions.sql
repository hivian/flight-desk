-- A thesis written after a trade that left without one, keyed by the trade's opening fill. Written once.
CREATE TABLE late_decision (
  trade_id TEXT PRIMARY KEY,
  decision_json TEXT NOT NULL CHECK (json_valid(decision_json)),
  written_at INTEGER NOT NULL
);

CREATE TRIGGER late_decision_no_update BEFORE UPDATE ON late_decision
BEGIN SELECT RAISE(ABORT, 'late_decision is insert-only'); END;

CREATE TRIGGER late_decision_no_delete BEFORE DELETE ON late_decision
BEGIN SELECT RAISE(ABORT, 'late_decision is insert-only'); END;
