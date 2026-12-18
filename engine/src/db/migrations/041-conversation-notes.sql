-- The notes Hermes writes of a spoken conversation at the desk (Cmd+E), when the trader asks him for one: a kind of
-- their own, read in a section of their own. SQLite cannot change a CHECK: the table is built again, its rows with it,
-- and its guard against changes after it.
CREATE TABLE coaching_note_next (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('weekly', 'note', 'conversation')),
  body TEXT NOT NULL,
  written_at INTEGER NOT NULL
);
INSERT INTO coaching_note_next (id, kind, body, written_at) SELECT id, kind, body, written_at FROM coaching_note;
DROP TABLE coaching_note;
ALTER TABLE coaching_note_next RENAME TO coaching_note;
CREATE TRIGGER coaching_note_no_update BEFORE UPDATE ON coaching_note
BEGIN SELECT RAISE(ABORT, 'coaching_note is insert-only'); END;
