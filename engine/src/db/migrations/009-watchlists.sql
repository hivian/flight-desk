-- Named lists of followed stocks, in the trader's order. Preferences, not the journal: rows change and go.
-- watchlist_item (008) only seeds the first list.
CREATE TABLE watchlist (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  position INTEGER NOT NULL
);

CREATE TABLE watchlist_entry (
  watchlist_id TEXT NOT NULL REFERENCES watchlist (id) ON DELETE CASCADE,
  symbol TEXT NOT NULL,
  currency TEXT NOT NULL,
  primary_exchange TEXT NOT NULL,
  position INTEGER NOT NULL,
  PRIMARY KEY (watchlist_id, symbol)
);
