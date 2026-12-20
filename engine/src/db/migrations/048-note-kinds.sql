-- Two kinds of their own for Hermes' notes, so the journal can sort them: the daily signal (signal) and the observation
-- month's review (review); the stocks' dossiers stay notes with their symbol. The notes already written are sorted once
-- by how their body starts. The table is built again (SQLite cannot change a CHECK), its rows, ids and dates with it,
-- and both guards against changes after it (041 had brought back only the one on updates).
CREATE TABLE coaching_note_next (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('weekly', 'review', 'signal', 'note', 'conversation')),
  body TEXT NOT NULL,
  written_at INTEGER NOT NULL,
  symbol TEXT
);
INSERT INTO coaching_note_next (id, kind, body, written_at, symbol)
SELECT id,
  CASE
    WHEN kind <> 'note' THEN kind
    WHEN ltrim(body, ' *#' || char(10)) LIKE 'Signal du jour%'
      OR ltrim(body, ' *#' || char(10)) LIKE 'Signal of the day%'
      OR ltrim(body, ' *#' || char(10)) LIKE 'Daily signal%' THEN 'signal'
    -- `_` for the apostrophe, straight or curly.
    WHEN ltrim(body, ' *#' || char(10)) LIKE 'Bilan de la période d_observation%'
      OR ltrim(body, ' *#' || char(10)) LIKE 'Bilan d_observation%'
      OR ltrim(body, ' *#' || char(10)) LIKE 'Observation%' THEN 'review'
    ELSE kind
  END,
  body, written_at, symbol
FROM coaching_note;
DROP TABLE coaching_note;
ALTER TABLE coaching_note_next RENAME TO coaching_note;
CREATE TRIGGER coaching_note_no_update BEFORE UPDATE ON coaching_note
BEGIN SELECT RAISE(ABORT, 'coaching_note is insert-only'); END;
CREATE TRIGGER coaching_note_no_delete BEFORE DELETE ON coaching_note
BEGIN SELECT RAISE(ABORT, 'coaching_note is insert-only'); END;
