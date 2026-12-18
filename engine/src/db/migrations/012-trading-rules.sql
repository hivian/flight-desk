-- Rules of process: proposed by Hermes from a pattern in the trades, or written by the trader. The adopted ones are
-- recalled in the ticket and checked by Hermes on each verdict. Preferences, not the journal: a rule's status changes.
CREATE TABLE trading_rule (
  id TEXT PRIMARY KEY,
  text TEXT NOT NULL,
  reason TEXT,
  author TEXT NOT NULL CHECK (author IN ('hermes', 'trader')),
  status TEXT NOT NULL CHECK (status IN ('proposed', 'adopted', 'rejected', 'retired')),
  proposed_at INTEGER NOT NULL,
  decided_at INTEGER
);

-- The adopted rules a verdict found broken, written with it, once.
ALTER TABLE trade_review ADD COLUMN broken_rules TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(broken_rules));
