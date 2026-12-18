-- The lab, third pass: blind runs (names, prices and dates masked), the strategy's source kept for the holdout's
-- once-per-version rule, and the backtests Hermes runs on the research period.
ALTER TABLE lab_run ADD COLUMN blind INTEGER NOT NULL DEFAULT 0 CHECK (blind IN (0, 1));
ALTER TABLE lab_run ADD COLUMN source_json TEXT CHECK (source_json IS NULL OR json_valid(source_json));

-- A research run never plays into the holdout (2023-01-01, Paris): the runs made before the split stop at its eve.
UPDATE lab_run SET end_time = 1672527599999 WHERE start_time < 1672527600000 AND (end_time IS NULL OR end_time >= 1672527600000);

-- The clock steps from one bar time to the next over every stock: found by the index, not by a scan.
CREATE INDEX lab_bar_by_time ON lab_bar (time);

CREATE TABLE lab_backtest (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES lab_run (id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  clock INTEGER NOT NULL,
  name TEXT NOT NULL,
  spec_json TEXT NOT NULL CHECK (json_valid(spec_json)),
  result_json TEXT NOT NULL CHECK (json_valid(result_json))
);
CREATE INDEX lab_backtest_by_run ON lab_backtest (run_id, created_at);
