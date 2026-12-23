-- AvioBench: a public feed of aviation AI benchmarks and their results.

CREATE TABLE users (
  id         INTEGER PRIMARY KEY,
  github_id  INTEGER NOT NULL UNIQUE,
  login      TEXT NOT NULL,
  name       TEXT,
  blocked    INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);

-- Categories are made by the developers themselves. A few starters are there
-- so the first person to post has something to pick. "hue" is the colour (0-7).
CREATE TABLE categories (
  id         INTEGER PRIMARY KEY,
  slug       TEXT NOT NULL UNIQUE,
  name       TEXT NOT NULL,
  hue        INTEGER NOT NULL DEFAULT 0,
  starter    INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
INSERT INTO categories (slug, name, hue, starter) VALUES
  ('regulations', 'Regulations', 0, 1),
  ('maintenance', 'Maintenance', 1, 1),
  ('flight-operations', 'Flight operations', 2, 1),
  ('air-traffic', 'Air traffic', 3, 1),
  ('safety', 'Safety', 4, 1),
  ('training', 'Training', 5, 1);

CREATE TABLE benchmarks (
  id          INTEGER PRIMARY KEY,
  slug        TEXT NOT NULL UNIQUE,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category_id INTEGER NOT NULL REFERENCES categories(id),
  name        TEXT NOT NULL,
  summary     TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  url         TEXT NOT NULL,
  task_count  INTEGER,
  metric      TEXT NOT NULL DEFAULT 'Score',
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
CREATE INDEX benchmarks_user ON benchmarks(user_id);
CREATE INDEX benchmarks_category ON benchmarks(category_id);

-- Every result is a number from 0 to 100 where higher is better, so results
-- from different benchmarks can be put side by side. "model_key" is the model
-- name without spaces, capitals or punctuation, so "GPT 5" and "gpt-5" match.
CREATE TABLE scores (
  id           INTEGER PRIMARY KEY,
  benchmark_id INTEGER NOT NULL REFERENCES benchmarks(id) ON DELETE CASCADE,
  model        TEXT NOT NULL,
  model_key    TEXT NOT NULL,
  score        REAL NOT NULL CHECK (score >= 0 AND score <= 100),
  run_date     TEXT,
  source_url   TEXT,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
CREATE INDEX scores_benchmark ON scores(benchmark_id, score DESC);
CREATE INDEX scores_model ON scores(model_key);
