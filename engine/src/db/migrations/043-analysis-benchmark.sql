-- Hermes' record read against the market and his own plan: the S&P 500's closes on the analysis' day and five and
-- twenty sessions later, and which of the plan's target or stop the daily highs and lows touched first within twenty
-- sessions. Null on the analyses scored before, filled by the next pass.
ALTER TABLE chart_analysis ADD COLUMN benchmark_at REAL;
ALTER TABLE chart_analysis ADD COLUMN benchmark_5 REAL;
ALTER TABLE chart_analysis ADD COLUMN benchmark_20 REAL;
ALTER TABLE chart_analysis ADD COLUMN plan_hit TEXT CHECK (plan_hit IN ('target', 'stop', 'neither'));
