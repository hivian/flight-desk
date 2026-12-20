-- The hours the chart showed when an analysis was asked (regular, or extended with the pre-market and the after-hours):
-- Hermes reads its bars, indicators and swings in them. The analyses asked before were read in the regular hours.
ALTER TABLE chart_analysis ADD COLUMN session TEXT NOT NULL DEFAULT 'regular' CHECK (session IN ('regular', 'extended'));
