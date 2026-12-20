-- The trader's tags on a trade, keyed by its opening fill: the setup of a trade whose decision names none (placed
-- elsewhere, or sent without one) and the mistakes seen once it closed. His annotations, changed at will; the
-- decision itself stays insert-only.
CREATE TABLE trade_tag (
  trade_id TEXT PRIMARY KEY,
  setup TEXT,
  mistakes TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(mistakes)),
  updated_at INTEGER NOT NULL
);

-- The mistakes Hermes saw in a trade, from the trader's list, written once with his verdict: a proposal, the trader's
-- own tags are what count.
ALTER TABLE trade_review ADD COLUMN mistakes TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(mistakes));
