-- Hermes' verdict on a closed trade, keyed by its opening fill. Written once: a judgement is not revised afterwards.
CREATE TABLE trade_review (
  trade_id TEXT PRIMARY KEY,
  verdict TEXT NOT NULL CHECK (verdict IN ('plan_followed', 'early_exit', 'ignored_invalidation', 'wrong_thesis', 'lucky_win')),
  reasons TEXT NOT NULL,
  reviewed_at INTEGER NOT NULL
);

CREATE TRIGGER trade_review_no_update BEFORE UPDATE ON trade_review
BEGIN SELECT RAISE(ABORT, 'trade_review is insert-only'); END;

CREATE TRIGGER trade_review_no_delete BEFORE DELETE ON trade_review
BEGIN SELECT RAISE(ABORT, 'trade_review is insert-only'); END;

-- Hermes' weekly reviews and coaching notes.
CREATE TABLE coaching_note (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('weekly', 'note')),
  body TEXT NOT NULL,
  written_at INTEGER NOT NULL
);

CREATE TRIGGER coaching_note_no_update BEFORE UPDATE ON coaching_note
BEGIN SELECT RAISE(ABORT, 'coaching_note is insert-only'); END;

CREATE TRIGGER coaching_note_no_delete BEFORE DELETE ON coaching_note
BEGIN SELECT RAISE(ABORT, 'coaching_note is insert-only'); END;

-- Settings changed from the desk's Réglages view, one JSON document per key.
CREATE TABLE desk_setting (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL CHECK (json_valid(value_json))
);
