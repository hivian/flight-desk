-- The object tree: a drawing's own name, and whether the trader hid it or locked it, kept with it.
ALTER TABLE chart_drawing ADD COLUMN name TEXT;
ALTER TABLE chart_drawing ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;
ALTER TABLE chart_drawing ADD COLUMN locked INTEGER NOT NULL DEFAULT 0;

-- A stock's drawings saved under a name, applied again on a stock later: the drawings as they were, with the last price
-- then, for the prices to be scaled to another stock.
CREATE TABLE drawing_set (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  symbol TEXT NOT NULL,
  last_price REAL,
  drawings_json TEXT NOT NULL,
  saved_at INTEGER NOT NULL
);
