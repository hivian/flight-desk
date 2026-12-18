-- A drawing's line: dashed or dotted, as the trader set it in the object tree; null is a plain line.
ALTER TABLE chart_drawing ADD COLUMN dash TEXT CHECK (dash IS NULL OR dash IN ('dashed', 'dotted'));
