-- Email updates: people who asked to hear about new and updated benchmarks,
-- and what has been sent to them.

-- An address counts only once its owner has pressed the button in the first
-- email ("confirmed_at"). Addresses that never do are deleted after a week, and
-- so is the address of anyone who unsubscribes. "key" is the secret part of the
-- links in that person's emails. Not connected to the accounts in "users".
CREATE TABLE subscribers (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  email        TEXT NOT NULL UNIQUE,
  key          TEXT NOT NULL UNIQUE,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  links_sent   INTEGER NOT NULL DEFAULT 0,
  link_sent_at TEXT,
  confirmed_at TEXT
);

-- One row for each thing the subscribers are told: a new benchmark, or new
-- results on one. It covers the results added after "since", up to "seen_until".
-- "last_subscriber" is how far down the list the sending has come.
CREATE TABLE notices (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  benchmark_id    INTEGER NOT NULL REFERENCES benchmarks(id) ON DELETE CASCADE,
  kind            TEXT NOT NULL CHECK (kind IN ('new', 'update')),
  since           TEXT NOT NULL,
  seen_until      TEXT NOT NULL,
  created_at      TEXT NOT NULL,
  last_subscriber INTEGER NOT NULL DEFAULT 0,
  finished_at     TEXT
);
CREATE INDEX notices_benchmark ON notices(benchmark_id);

-- Posts that are already on the site are not news.
INSERT INTO notices (benchmark_id, kind, since, seen_until, created_at, finished_at)
SELECT id, 'new', '', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), strftime('%Y-%m-%dT%H:%M:%SZ', 'now'),
       strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
  FROM benchmarks;
