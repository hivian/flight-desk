-- Every alert the desk tried to send, and whether Hermes took it: a reminder waits a day after a delivered one.
CREATE TABLE alert (
  id INTEGER PRIMARY KEY,
  key TEXT NOT NULL,
  message TEXT NOT NULL,
  delivered INTEGER NOT NULL CHECK (delivered IN (0, 1)),
  error TEXT,
  at INTEGER NOT NULL
);

CREATE INDEX alert_by_key ON alert (key, at);

CREATE TRIGGER alert_no_update BEFORE UPDATE ON alert
BEGIN SELECT RAISE(ABORT, 'alert is insert-only'); END;

CREATE TRIGGER alert_no_delete BEFORE DELETE ON alert
BEGIN SELECT RAISE(ABORT, 'alert is insert-only'); END;
