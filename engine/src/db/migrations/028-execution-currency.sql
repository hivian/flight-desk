-- A fill in any currency the desk trades (HKD since the Hong Kong listings). The currency CHECK of 002 refused one,
-- INSERT OR IGNORE kept it quiet, its commission then failed the foreign key and every fill of the day stayed unread.
-- The currencies are the code's (`CURRENCIES`), checked at the broker's boundary. SQLite rebuilds a table to change
-- a constraint, and its child with it: a rename carries the child's reference to the new table.
CREATE TABLE broker_execution_new (
  exec_id TEXT PRIMARY KEY,
  perm_id INTEGER NOT NULL,
  order_ref TEXT,
  symbol TEXT NOT NULL,
  currency TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('BUY', 'SELL')),
  qty REAL NOT NULL CHECK (qty > 0),
  price REAL NOT NULL CHECK (price > 0),
  fx_to_base REAL NOT NULL CHECK (fx_to_base > 0),
  executed_at INTEGER NOT NULL
);
INSERT INTO broker_execution_new SELECT * FROM broker_execution;

CREATE TABLE broker_commission_new (
  exec_id TEXT PRIMARY KEY REFERENCES broker_execution_new (exec_id),
  commission REAL NOT NULL
);
INSERT INTO broker_commission_new SELECT * FROM broker_commission;

DROP TABLE broker_commission;
DROP TABLE broker_execution;
ALTER TABLE broker_execution_new RENAME TO broker_execution;
ALTER TABLE broker_commission_new RENAME TO broker_commission;

CREATE INDEX broker_execution_by_time ON broker_execution (executed_at);

CREATE TRIGGER broker_execution_no_update BEFORE UPDATE ON broker_execution
BEGIN SELECT RAISE(ABORT, 'broker_execution is insert-only'); END;

CREATE TRIGGER broker_execution_no_delete BEFORE DELETE ON broker_execution
BEGIN SELECT RAISE(ABORT, 'broker_execution is insert-only'); END;

CREATE TRIGGER broker_commission_no_update BEFORE UPDATE ON broker_commission
BEGIN SELECT RAISE(ABORT, 'broker_commission is insert-only'); END;

CREATE TRIGGER broker_commission_no_delete BEFORE DELETE ON broker_commission
BEGIN SELECT RAISE(ABORT, 'broker_commission is insert-only'); END;
