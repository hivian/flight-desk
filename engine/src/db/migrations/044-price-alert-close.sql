-- A price alert reached by a bar's close instead of a quote: the bar's unit (CloseUnit), null for a touch. Such an
-- alert judges the bars that close after rearm_at (set at each change and at each crossing of one that repeats: the
-- end of the bar that crossed), after created_at while rearm_at is null.
ALTER TABLE price_alert ADD COLUMN close_unit TEXT;
