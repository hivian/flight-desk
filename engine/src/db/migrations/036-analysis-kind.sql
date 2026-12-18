-- The kind of a chart analysis: standard (the chart as the trader sees it: its indicators, drawings, unit and range)
-- or elliott (the Elliott Wave template, the counting protocol, the two scenarios).
ALTER TABLE chart_analysis ADD COLUMN kind TEXT NOT NULL DEFAULT 'standard';
