-- A post's graph is drawn as bars (one score per model) or as dots, where each
-- model's score is set against a second number the author names, such as cost
-- or time. "x_label" is that name; "x_value" is the second number of a result.

ALTER TABLE benchmarks ADD COLUMN chart TEXT NOT NULL DEFAULT 'bars' CHECK (chart IN ('bars', 'dots'));
ALTER TABLE benchmarks ADD COLUMN x_label TEXT NOT NULL DEFAULT '';
ALTER TABLE scores ADD COLUMN x_value REAL CHECK (x_value IS NULL OR x_value >= 0);
