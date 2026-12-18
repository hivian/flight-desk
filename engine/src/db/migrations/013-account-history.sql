-- The account's value at each day's close, from IBKR's Flex statements, with the deposits (positive) and withdrawals
-- of that day in the base currency. A later statement rewrites a day: IBKR revises its figures.
CREATE TABLE account_day (
  day TEXT PRIMARY KEY CHECK (day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  nav REAL NOT NULL,
  flows REAL NOT NULL DEFAULT 0
);
