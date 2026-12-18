-- The Fortuneo statements as imported (the PEA's stock operations and its cash account), kept whole: the report is
-- read from them each time. One row per distinct content.
CREATE TABLE fortuneo_file (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  sha256 TEXT NOT NULL UNIQUE,
  content TEXT NOT NULL,
  imported_at INTEGER NOT NULL
);
