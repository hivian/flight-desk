-- The lab, second pass: the companies' dated events (reports, dividends) for the guard and the cash, the drawings tied
-- to a bracket (gone with it), a run's last day, and Hermes' trade proposals for the paper account.
ALTER TABLE lab_symbol ADD COLUMN isin TEXT;
ALTER TABLE lab_drawing ADD COLUMN bracket TEXT;
ALTER TABLE lab_run ADD COLUMN end_time INTEGER;

CREATE TABLE lab_company_event (
  symbol TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('report', 'dividend')),
  day TEXT NOT NULL,
  amount REAL,
  PRIMARY KEY (symbol, kind, day)
) WITHOUT ROWID;

CREATE TABLE lab_proposal (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES lab_run (id) ON DELETE CASCADE,
  symbol TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('LONG', 'SHORT')),
  order_type TEXT NOT NULL CHECK (order_type IN ('MKT', 'LMT', 'STP')),
  entry REAL,
  stop REAL NOT NULL,
  target REAL NOT NULL,
  risk_pct REAL NOT NULL,
  thesis TEXT NOT NULL,
  invalidation TEXT NOT NULL,
  setup TEXT NOT NULL,
  at INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('proposed', 'opened', 'dismissed'))
);
CREATE INDEX lab_proposal_by_run ON lab_proposal (run_id, at);
