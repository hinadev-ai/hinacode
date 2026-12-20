-- A public, read-only snapshot of an artifact. Anyone holding /s/<id>/ can view it, so the id is the only secret, and one artifact of one user has at most one share.
CREATE TABLE share (
  id TEXT PRIMARY KEY,              -- 16 random bytes as base64url, the path segment of the public URL
  user_id TEXT NOT NULL,            -- the Clerk user who shared it, the only one who can replace or revoke it
  artifact_id TEXT NOT NULL,        -- the artifact's id in the desktop app
  title TEXT NOT NULL,
  entry TEXT NOT NULL,              -- the file served at /s/<id>/
  revision INTEGER NOT NULL,        -- the files live under <id>/<revision>/ in the SHARES bucket; random, so concurrent replaces never write the same keys
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (user_id, artifact_id)
);
