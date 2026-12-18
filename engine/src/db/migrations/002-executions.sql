CREATE TABLE broker_execution (
  exec_id TEXT PRIMARY KEY,
  perm_id INTEGER NOT NULL,
  order_ref TEXT,
  symbol TEXT NOT NULL,
  currency TEXT NOT NULL CHECK (currency IN ('EUR', 'USD')),
  side TEXT NOT NULL CHECK (side IN ('BUY', 'SELL')),
  qty REAL NOT NULL CHECK (qty > 0),
  price REAL NOT NULL CHECK (price > 0),
  fx_to_base REAL NOT NULL CHECK (fx_to_base > 0),
  executed_at INTEGER NOT NULL
);

CREATE INDEX broker_execution_by_time ON broker_execution (executed_at);

-- Reported apart from the fill, sometimes later: its own row, in the base currency.
CREATE TABLE broker_commission (
  exec_id TEXT PRIMARY KEY REFERENCES broker_execution (exec_id),
  commission REAL NOT NULL
);

CREATE TRIGGER broker_execution_no_update BEFORE UPDATE ON broker_execution
BEGIN SELECT RAISE(ABORT, 'broker_execution is insert-only'); END;

CREATE TRIGGER broker_execution_no_delete BEFORE DELETE ON broker_execution
BEGIN SELECT RAISE(ABORT, 'broker_execution is insert-only'); END;

CREATE TRIGGER broker_commission_no_update BEFORE UPDATE ON broker_commission
BEGIN SELECT RAISE(ABORT, 'broker_commission is insert-only'); END;

CREATE TRIGGER broker_commission_no_delete BEFORE DELETE ON broker_commission
BEGIN SELECT RAISE(ABORT, 'broker_commission is insert-only'); END;
