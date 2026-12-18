-- Price alerts, in the lists' database: common to both accounts, as the lists are. An alert waits for the price to
-- reach it from the side it was set on (direction), is triggered once, then told to Hermes (notified_at).
CREATE TABLE price_alert (
  id TEXT PRIMARY KEY,
  symbol TEXT NOT NULL,
  currency TEXT NOT NULL,
  primary_exchange TEXT NOT NULL,
  price REAL NOT NULL CHECK (price > 0),
  direction TEXT NOT NULL CHECK (direction IN ('above', 'below')),
  created_at INTEGER NOT NULL,
  triggered_at INTEGER,
  triggered_price REAL,
  notified_at INTEGER
);

CREATE INDEX price_alert_waiting ON price_alert (symbol) WHERE triggered_at IS NULL;
