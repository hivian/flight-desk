-- Where the lab's bars come from, kept for reproducibility: each stock's source and adjustment as harvested, and the
-- source a run plays on, pinned at its creation. Everything harvested so far came from IBKR's TRADES bars, adjusted for
-- splits only (measured 20 Dec. 2026 against Alpaca's: the same closes once split-adjusted); the runs made before played
-- on them, and without the companies' events: none was ever harvested (no ISIN from IBKR for a US stock).
ALTER TABLE lab_symbol ADD COLUMN source TEXT NOT NULL DEFAULT 'ibkr' CHECK (source IN ('ibkr', 'alpaca', 'simulated'));
ALTER TABLE lab_symbol ADD COLUMN adjustment TEXT NOT NULL DEFAULT 'split';
ALTER TABLE lab_run ADD COLUMN bar_source TEXT NOT NULL DEFAULT 'ibkr' CHECK (bar_source IN ('ibkr', 'alpaca', 'simulated'));
-- Whether the run plays the dividends and the earnings blackout: pinned at its creation, as the bars, with the events
-- known then (lab_company_event.known_at up to the run's created_at), not those harvested since.
ALTER TABLE lab_run ADD COLUMN company_events INTEGER NOT NULL DEFAULT 0;
-- When each event entered the lab: kept when it is read again, so that a run never meets one harvested after it began.
ALTER TABLE lab_company_event ADD COLUMN known_at INTEGER NOT NULL DEFAULT 0;

-- A stock harvested again from another source: its previous bars moved here first, never lost, with the source and
-- adjustment they were harvested with. A run pinned to that source keeps reading them.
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
CREATE INDEX lab_bar_replaced_by_time ON lab_bar_replaced (source, time);
