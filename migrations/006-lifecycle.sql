CREATE TABLE incident_activity (
  seq INTEGER PRIMARY KEY, incident TEXT NOT NULL,
  revision TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('open','resolved')),
  changed INTEGER NOT NULL, release TEXT NOT NULL
) STRICT;
CREATE INDEX activity_recent ON incident_activity(incident,seq DESC);
CREATE INDEX activity_expiry ON incident_activity(changed);
CREATE TRIGGER activity_bound AFTER INSERT ON incident_activity BEGIN
  DELETE FROM incident_activity WHERE incident=NEW.incident AND seq < COALESCE((
    SELECT seq FROM incident_activity WHERE incident=NEW.incident ORDER BY seq DESC LIMIT 1 OFFSET 11
  ),0);
END;
CREATE TRIGGER activity_expired_incident AFTER DELETE ON incident_catalog BEGIN
  DELETE FROM incident_activity WHERE incident=OLD.id;
END;
