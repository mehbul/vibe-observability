-- At most one link (or unlinked revision tombstone) per retained incident.
CREATE TABLE incident_issue (
  incident TEXT PRIMARY KEY, revision TEXT NOT NULL,
  repository TEXT NOT NULL, number INTEGER CHECK(number BETWEEN 1 AND 2147483647)
) STRICT;
CREATE TRIGGER issue_expired_incident AFTER DELETE ON incident_catalog BEGIN
  DELETE FROM incident_issue WHERE incident=OLD.id;
END;
