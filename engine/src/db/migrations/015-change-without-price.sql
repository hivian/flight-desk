-- An order at the market waiting for the open has no price: its cancel is written without a price before it. SQLite
-- changes no column in place, so the table is rebuilt, its history and its insert-only guard kept.
CREATE TABLE order_change_next (
  id INTEGER PRIMARY KEY,
  order_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('entry', 'stop', 'target')),
  change TEXT NOT NULL CHECK (change IN ('cancel', 'price')),
  price_before REAL,
  price_after REAL,
  error TEXT,
  at INTEGER NOT NULL
);
INSERT INTO order_change_next SELECT id, order_id, symbol, role, change, price_before, price_after, error, at FROM order_change;
DROP TABLE order_change;
ALTER TABLE order_change_next RENAME TO order_change;

CREATE TRIGGER order_change_no_update BEFORE UPDATE ON order_change
BEGIN SELECT RAISE(ABORT, 'order_change is insert-only'); END;

CREATE TRIGGER order_change_no_delete BEFORE DELETE ON order_change
BEGIN SELECT RAISE(ABORT, 'order_change is insert-only'); END;
