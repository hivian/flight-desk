-- Hermes' chart analyses: asked from the page, answered by Hermes through the MCP tools, with the drawings it left.
CREATE TABLE chart_analysis (
  id TEXT PRIMARY KEY,
  symbol TEXT NOT NULL,
  period TEXT NOT NULL,
  question TEXT NOT NULL,
  indicators_json TEXT NOT NULL CHECK (json_valid(indicators_json)),
  visible_json TEXT CHECK (visible_json IS NULL OR json_valid(visible_json)),
  status TEXT NOT NULL CHECK (status IN ('pending', 'done')),
  answer TEXT,
  bias TEXT,
  chosen_indicators_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(chosen_indicators_json)),
  drawing_ids_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(drawing_ids_json)),
  requested_at INTEGER NOT NULL,
  answered_at INTEGER
);

CREATE INDEX chart_analysis_by_symbol ON chart_analysis (symbol, requested_at);
