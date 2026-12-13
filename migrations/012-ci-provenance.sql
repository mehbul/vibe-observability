-- Writes require a separate deploy credential, not the ingest role.
CREATE TABLE ci_deployments (
  service TEXT NOT NULL, release TEXT NOT NULL, repository TEXT NOT NULL,
  commit_sha TEXT NOT NULL, files TEXT NOT NULL,
  PRIMARY KEY(service,release)
) WITHOUT ROWID;
-- Holds only an approved file index/line, never a stack or unregistered path.
ALTER TABLE events ADD COLUMN ci_frame TEXT;
