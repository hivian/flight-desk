-- A stop or a target cut to part of the position is a change too: its quantity before and after, the price left alone.
CREATE TABLE order_change_next (
  id INTEGER PRIMARY KEY,
  order_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('entry', 'stop', 'target')),
  change TEXT NOT NULL CHECK (change IN ('cancel', 'price', 'qty')),
  price_before REAL,
  price_after REAL,
  qty_before REAL,
  qty_after REAL,
  error TEXT,
  at INTEGER NOT NULL
);
INSERT INTO order_change_next (id, order_id, symbol, role, change, price_before, price_after, error, at)
  SELECT id, order_id, symbol, role, change, price_before, price_after, error, at FROM order_change;
DROP TABLE order_change;
ALTER TABLE order_change_next RENAME TO order_change;

CREATE TRIGGER order_change_no_update BEFORE UPDATE ON order_change
BEGIN SELECT RAISE(ABORT, 'order_change is insert-only'); END;

CREATE TRIGGER order_change_no_delete BEFORE DELETE ON order_change
BEGIN SELECT RAISE(ABORT, 'order_change is insert-only'); END;
