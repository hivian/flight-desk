-- Where the lab's bars come from, kept for reproducibility: each stock's source and adjustment as harvested, and the
-- sources a run played on. Everything harvested so far came from IBKR's TRADES bars, adjusted for splits only (measured
-- 20 Dec. 2026 against Alpaca's: the same closes once split-adjusted); the runs made before played on them.
ALTER TABLE lab_symbol ADD COLUMN source TEXT NOT NULL DEFAULT 'ibkr' CHECK (source IN ('ibkr', 'alpaca', 'simulated'));
ALTER TABLE lab_symbol ADD COLUMN adjustment TEXT NOT NULL DEFAULT 'split';
ALTER TABLE lab_run ADD COLUMN bar_sources TEXT NOT NULL DEFAULT 'ibkr';

-- A stock harvested again from another source: its previous bars moved here first, never lost, with the source and
-- adjustment they were harvested with, for the runs that played on them.
CREATE TABLE lab_bar_replaced (
  symbol TEXT NOT NULL,
  source TEXT NOT NULL,
  adjustment TEXT NOT NULL,
  replaced_at INTEGER NOT NULL,
  time INTEGER NOT NULL,
  open REAL NOT NULL,
  high REAL NOT NULL,
  low REAL NOT NULL,
  close REAL NOT NULL,
  volume REAL NOT NULL,
  PRIMARY KEY (symbol, replaced_at, time)
) WITHOUT ROWID;
