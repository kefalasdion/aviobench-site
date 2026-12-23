-- When the person's GitHub account was made, as GitHub reports it at sign-in.
-- Very new accounts cannot post yet: that keeps throwaway spam accounts out.
-- Empty for people who signed in before this was recorded; they are not held back.

ALTER TABLE users ADD COLUMN github_created_at TEXT;
