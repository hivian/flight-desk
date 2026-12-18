-- The page's preferences the trader keeps across browsers and origins (the chart's settings and templates, the
-- screener's screens), by key, as JSON the page alone reads: in the lists' database, common to both accounts.
CREATE TABLE desk_pref (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
