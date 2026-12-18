-- Titled sections that split a list, as on TradingView. They share the entries' positions: a section heads the stocks
-- under it until the next one.
CREATE TABLE watchlist_section (
  id TEXT PRIMARY KEY,
  watchlist_id TEXT NOT NULL REFERENCES watchlist (id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  position INTEGER NOT NULL
);
