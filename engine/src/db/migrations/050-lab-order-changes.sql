-- The lab's order changes, kept from here on: a working entry, stop or target Hermes moved, resized or cancelled. The
-- order itself keeps only its last price and size. Each order already placed gets a first row, at its run's clock, saying
-- from when its changes are kept: a move made before left only its result in the order.
CREATE TABLE lab_order_change (
  id INTEGER PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES lab_run (id) ON DELETE CASCADE,
  order_id TEXT NOT NULL,
  at INTEGER NOT NULL,
  change TEXT NOT NULL CHECK (change IN ('price', 'qty', 'cancel', 'log_start')),
  value_before REAL,
  value_after REAL
);
CREATE INDEX lab_order_change_by_run ON lab_order_change (run_id, order_id);

CREATE TRIGGER lab_order_change_no_update BEFORE UPDATE ON lab_order_change
BEGIN SELECT RAISE(ABORT, 'lab_order_change is insert-only'); END;

INSERT INTO lab_order_change (run_id, order_id, at, change)
  SELECT o.run_id, o.id, r.clock, 'log_start' FROM lab_order o JOIN lab_run r ON r.id = o.run_id;

-- The strategy as rules a trader could follow by hand, setup by setup, beside its note: the versions written before have none.
ALTER TABLE lab_strategy ADD COLUMN rules_json TEXT CHECK (rules_json IS NULL OR json_valid(rules_json));
