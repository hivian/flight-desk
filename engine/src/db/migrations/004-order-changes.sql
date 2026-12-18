-- Every cancel or price change the desk asks for, with the broker's answer: moving a stop is a decision too.
CREATE TABLE order_change (
  id INTEGER PRIMARY KEY,
  order_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('entry', 'stop', 'target')),
  change TEXT NOT NULL CHECK (change IN ('cancel', 'price')),
  price_before REAL NOT NULL,
  price_after REAL,
  error TEXT,
  at INTEGER NOT NULL
);

-- Emergency stop: the latest row is the current state, the whole table its history.
CREATE TABLE trading_halt (
  id INTEGER PRIMARY KEY,
  halted INTEGER NOT NULL CHECK (halted IN (0, 1)),
  at INTEGER NOT NULL
);

CREATE TRIGGER order_change_no_update BEFORE UPDATE ON order_change
BEGIN SELECT RAISE(ABORT, 'order_change is insert-only'); END;

CREATE TRIGGER order_change_no_delete BEFORE DELETE ON order_change
BEGIN SELECT RAISE(ABORT, 'order_change is insert-only'); END;

CREATE TRIGGER trading_halt_no_update BEFORE UPDATE ON trading_halt
BEGIN SELECT RAISE(ABORT, 'trading_halt is insert-only'); END;

CREATE TRIGGER trading_halt_no_delete BEFORE DELETE ON trading_halt
BEGIN SELECT RAISE(ABORT, 'trading_halt is insert-only'); END;
