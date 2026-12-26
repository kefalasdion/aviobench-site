-- A benchmark can measure anything, not only a score from 0 to 100.
--
-- "measure" is the kind of main result: a score, a time, a cost, errors, or
-- something else. "unit" goes with it ("s", "$"), and "better" says whether a
-- higher or a lower number is the better one. Only scores count towards the
-- model scores, because seconds and dollars cannot be averaged with them.
--
-- "extras" lists up to four more numbers the author measured for every model,
-- as [{"slot": 1, "name": "Cost per task", "unit": "$"}]. A result keeps its
-- values by slot, as {"1": 0.42}, so renaming one never moves the numbers.
--
-- "method" and "timing" say how the test was run, and what was timed.
ALTER TABLE benchmarks ADD COLUMN measure TEXT NOT NULL DEFAULT 'score'
  CHECK (measure IN ('score', 'time', 'cost', 'errors', 'other'));
ALTER TABLE benchmarks ADD COLUMN unit TEXT NOT NULL DEFAULT '';
ALTER TABLE benchmarks ADD COLUMN better TEXT NOT NULL DEFAULT 'higher' CHECK (better IN ('higher', 'lower'));
ALTER TABLE benchmarks ADD COLUMN extras TEXT NOT NULL DEFAULT '[]';
ALTER TABLE benchmarks ADD COLUMN method TEXT NOT NULL DEFAULT '';
ALTER TABLE benchmarks ADD COLUMN timing TEXT NOT NULL DEFAULT '';

-- The second number of a dot graph is now the first of the extra numbers.
UPDATE benchmarks SET extras = json_array(json_object('slot', 1, 'name', x_label, 'unit', '')) WHERE x_label <> '';

-- The table of results is made again, because its rule "0 to 100" cannot be
-- taken off a table that exists. The site checks that rule itself, for scores.
-- "setting" tells two results of one model apart, such as "high thinking".
-- "low" and "high" are the worst and best of several runs.
-- "x_value" here and "x_label" above are no longer used. They stay so that the
-- site that is running keeps working while this change is put in place.
CREATE TABLE scores_new (
  id           INTEGER PRIMARY KEY,
  benchmark_id INTEGER NOT NULL REFERENCES benchmarks(id) ON DELETE CASCADE,
  model        TEXT NOT NULL,
  model_key    TEXT NOT NULL,
  score        REAL NOT NULL CHECK (score >= 0),
  run_date     TEXT,
  source_url   TEXT,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  x_value      REAL,
  extras       TEXT NOT NULL DEFAULT '{}',
  setting      TEXT NOT NULL DEFAULT '',
  runs         INTEGER CHECK (runs IS NULL OR runs >= 1),
  low          REAL CHECK (low IS NULL OR low >= 0),
  high         REAL CHECK (high IS NULL OR high >= low)
);
INSERT INTO scores_new (id, benchmark_id, model, model_key, score, run_date, source_url, created_at, x_value, extras)
SELECT id, benchmark_id, model, model_key, score, run_date, source_url, created_at, x_value,
       CASE WHEN x_value IS NULL THEN '{}' ELSE json_object('1', x_value) END
  FROM scores;
DROP TABLE scores;
ALTER TABLE scores_new RENAME TO scores;
CREATE INDEX scores_benchmark ON scores(benchmark_id, score DESC);
CREATE INDEX scores_model ON scores(model_key);
