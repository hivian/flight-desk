-- The account's value at the start of each desk day, per account: the day's P&L is counted from it, from midnight in
-- the desk's zone, not on IBKR's clock. Written once, by the day's first reading, and kept across a restart.
CREATE TABLE day_start (
  day TEXT NOT NULL,
  mode TEXT NOT NULL,
  nav REAL NOT NULL,
  PRIMARY KEY (day, mode)
);
