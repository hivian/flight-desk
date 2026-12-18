-- The trade an analysis of Hermes proposes, when its reading gives one: entry, stop, target and the sentence that
-- invalidates it. The page makes the ticket's plan of it in one click.
ALTER TABLE chart_analysis ADD COLUMN plan_json TEXT CHECK (plan_json IS NULL OR json_valid(plan_json));
