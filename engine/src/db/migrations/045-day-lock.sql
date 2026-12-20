-- The day's lock is a change of the limits like the others, kept with its reason: on (1) or off (0). A limit stays
-- positive. SQLite changes no constraint in place, so the table is rebuilt, its history and its insert-only guard kept.
CREATE TABLE risk_limit_change_next (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,
  value REAL NOT NULL CHECK (value > 0 OR (kind = 'DAY_LOCK' AND value = 0)),
  reason TEXT NOT NULL,
  at INTEGER NOT NULL
);
INSERT INTO risk_limit_change_next SELECT id, kind, value, reason, at FROM risk_limit_change;
DROP TABLE risk_limit_change;
ALTER TABLE risk_limit_change_next RENAME TO risk_limit_change;

CREATE TRIGGER risk_limit_change_no_update BEFORE UPDATE ON risk_limit_change
BEGIN SELECT RAISE(ABORT, 'risk_limit_change is insert-only'); END;

CREATE TRIGGER risk_limit_change_no_delete BEFORE DELETE ON risk_limit_change
BEGIN SELECT RAISE(ABORT, 'risk_limit_change is insert-only'); END;
