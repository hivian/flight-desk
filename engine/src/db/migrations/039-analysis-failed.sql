-- A request Hermes never answers (its session ended without recording, 1 Dec. 2026) is given up by the engine after a
-- while, as failed, the reason where its answer would be: the status admits it. SQLite cannot change a CHECK: the
-- table is built again, its rows and its index with it.
CREATE TABLE chart_analysis_next (
  id TEXT PRIMARY KEY,
  symbol TEXT NOT NULL,
  period TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'standard',
  question TEXT NOT NULL,
  indicators_json TEXT NOT NULL CHECK (json_valid(indicators_json)),
  visible_json TEXT CHECK (visible_json IS NULL OR json_valid(visible_json)),
  status TEXT NOT NULL CHECK (status IN ('pending', 'done', 'failed')),
  answer TEXT,
  bias TEXT,
  chosen_indicators_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(chosen_indicators_json)),
  drawing_ids_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(drawing_ids_json)),
  plan_json TEXT CHECK (plan_json IS NULL OR json_valid(plan_json)),
  close_at REAL,
  close_5 REAL,
  close_20 REAL,
  requested_at INTEGER NOT NULL,
  answered_at INTEGER
);
INSERT INTO chart_analysis_next (id, symbol, period, kind, question, indicators_json, visible_json, status, answer, bias, chosen_indicators_json, drawing_ids_json, plan_json, close_at, close_5, close_20, requested_at, answered_at)
  SELECT id, symbol, period, kind, question, indicators_json, visible_json, status, answer, bias, chosen_indicators_json, drawing_ids_json, plan_json, close_at, close_5, close_20, requested_at, answered_at FROM chart_analysis;
DROP TABLE chart_analysis;
ALTER TABLE chart_analysis_next RENAME TO chart_analysis;
CREATE INDEX chart_analysis_by_symbol ON chart_analysis (symbol, requested_at);
