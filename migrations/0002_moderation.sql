-- Moderation: people who help keep the site clean, and "report as spam" presses.

-- People the owner has made moderators. The owner is set in the site's
-- settings (ADMIN_GITHUB_IDS), not here, and cannot be removed from the site.
CREATE TABLE moderators (
  user_id    INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  added_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

-- One row each time someone reports a post. One per person per post. A report
-- a moderator has dismissed stays here, so the same person cannot raise it again.
CREATE TABLE reports (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  benchmark_id INTEGER NOT NULL REFERENCES benchmarks(id) ON DELETE CASCADE,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  dismissed    INTEGER NOT NULL DEFAULT 0,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  UNIQUE (benchmark_id, user_id)
);

CREATE INDEX reports_open ON reports(dismissed, benchmark_id);
CREATE INDEX reports_user ON reports(user_id, created_at);
