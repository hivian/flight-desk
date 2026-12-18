-- Stocks the trader added from the search or removed, over the engine's default list. A preference, not the journal.
CREATE TABLE watchlist_item (
  symbol TEXT PRIMARY KEY,
  currency TEXT NOT NULL,
  primary_exchange TEXT NOT NULL,
  followed INTEGER NOT NULL CHECK (followed IN (0, 1)),
  updated_at INTEGER NOT NULL
);
