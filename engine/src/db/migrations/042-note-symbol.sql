-- The stock a note of Hermes is about, when it is about one: a conversation at the desk on a chart, a stock of the
-- weekly dossier. The note then shows in the journal with its stock, and in Hermes' window on that stock. Null for the
-- notes about the trader himself (the week, the observation month) and for every note written before.
ALTER TABLE coaching_note ADD COLUMN symbol TEXT;
