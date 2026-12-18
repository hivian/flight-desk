-- A price alert that triggers again at each crossing: it stays waiting, for the price to cross back (direction flipped),
-- not before rearm_at. Each crossing is kept as a triggered copy of it, told to Hermes as a one-off alert is.
ALTER TABLE price_alert ADD COLUMN repeat INTEGER NOT NULL DEFAULT 0 CHECK (repeat IN (0, 1));
ALTER TABLE price_alert ADD COLUMN rearm_at INTEGER;
