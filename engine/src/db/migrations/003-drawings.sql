-- Drawings change as the trader edits them: an ordinary table, unlike the journal.
CREATE TABLE chart_drawing (
  id TEXT PRIMARY KEY,
  symbol TEXT NOT NULL,
  tool TEXT NOT NULL,
  points_json TEXT NOT NULL CHECK (json_valid(points_json)),
  text TEXT,
  updated_at INTEGER NOT NULL
);

CREATE INDEX chart_drawing_by_symbol ON chart_drawing (symbol);
