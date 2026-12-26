-- Posting from an AI agent: which agents a developer has connected, and the
-- records of the sign-in library that connects them.

-- One row for each agent a developer has allowed to post in their name. The
-- agent works only while its row is here: disconnecting deletes the row.
-- "client_name" is what the agent calls itself; nobody has checked it.
CREATE TABLE connections (
  id           TEXT PRIMARY KEY,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_name  TEXT NOT NULL,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  last_used_at TEXT
);
CREATE INDEX connections_user ON connections(user_id, created_at);

-- Records of the sign-in library (src/oauth-store.ts). Tokens are kept only as
-- a one-way fingerprint. "expires_at" is in seconds; empty means no end date.
CREATE TABLE oauth_store (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  metadata   TEXT,
  expires_at INTEGER
) WITHOUT ROWID;
CREATE INDEX oauth_store_expiry ON oauth_store(expires_at) WHERE expires_at IS NOT NULL;

-- Posts an agent has shown to its developer but not posted yet, exactly as they
-- would be saved. Nobody else can see them, and they are deleted after a day.
-- "slug" is filled in once the post is on the site, so asking twice posts once.
CREATE TABLE drafts (
  id         TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  content    TEXT NOT NULL,
  slug       TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
CREATE INDEX drafts_user ON drafts(user_id, created_at);
