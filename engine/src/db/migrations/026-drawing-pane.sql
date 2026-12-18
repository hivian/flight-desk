-- The pane a drawing sits on, when not the price's (an indicator's): drawn back there after a reload.
ALTER TABLE chart_drawing ADD COLUMN pane TEXT;
