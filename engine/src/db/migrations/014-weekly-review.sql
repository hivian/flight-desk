-- The trader's answers in the weekly review: one per closed trade of the week, and the week's own two (what to keep,
-- what to change), the week named by its Monday. Rewritten as the trader edits them.
CREATE TABLE weekly_review_answer (
  week TEXT NOT NULL CHECK (week GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  item TEXT NOT NULL,
  answer TEXT NOT NULL,
  written_at INTEGER NOT NULL,
  PRIMARY KEY (week, item)
);
