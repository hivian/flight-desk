-- What the price did after an analysis with a bias: the close of the analysis' day, then the closes five and twenty
-- sessions later, filled in by the engine as the sessions pass. Hermes' record (how often its bias was right, by how
-- much) is read from them; a neutral bias is never scored.
ALTER TABLE chart_analysis ADD COLUMN close_at REAL;
ALTER TABLE chart_analysis ADD COLUMN close_5 REAL;
ALTER TABLE chart_analysis ADD COLUMN close_20 REAL;
