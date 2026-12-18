-- The drawing set a drawing was applied from: a set applied on a stock replaces the drawings of the set applied before.
ALTER TABLE chart_drawing ADD COLUMN set_id TEXT;
