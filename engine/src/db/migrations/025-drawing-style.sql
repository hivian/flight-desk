-- A drawing's own look, where its tool has one (an Elliott wave's degree, colour, width): JSON the page alone reads.
ALTER TABLE chart_drawing ADD COLUMN style_json TEXT CHECK (style_json IS NULL OR json_valid(style_json));
