-- What moved the account's value besides the trades and the deposits: interest on the margin loan, dividends, the
-- broker's other fees, in the base currency on the day IBKR booked it. Read from the Flex statement's Cash
-- Transactions; a day without any is 0.
ALTER TABLE account_day ADD COLUMN other REAL NOT NULL DEFAULT 0;
