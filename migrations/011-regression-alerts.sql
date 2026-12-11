-- Local, read-only-to-the-UI alert history, independent for each database.
CREATE TABLE regression_alerts (
  id TEXT PRIMARY KEY, incident TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('recurrence','rate_spike')),
  group_id TEXT NOT NULL, anchor INTEGER NOT NULL, observed INTEGER NOT NULL, support_from INTEGER NOT NULL,
  payload TEXT NOT NULL
) STRICT;
CREATE INDEX alert_recency ON regression_alerts(anchor DESC,id DESC);
CREATE INDEX alert_group_time ON regression_alerts(group_id,anchor);
CREATE INDEX alert_expiry ON regression_alerts(support_from);
CREATE INDEX alert_incident ON regression_alerts(incident);
CREATE TABLE alert_scan_cursor (singleton INTEGER PRIMARY KEY CHECK(singleton=1), last_seen INTEGER NOT NULL, incident TEXT NOT NULL) STRICT;
CREATE TRIGGER alert_history_bound AFTER INSERT ON regression_alerts BEGIN
  DELETE FROM regression_alerts WHERE id=(
    SELECT id FROM regression_alerts ORDER BY anchor DESC,id DESC LIMIT 1 OFFSET 256
  );
END;
CREATE TRIGGER alerts_expired_incident AFTER DELETE ON incident_catalog BEGIN
  DELETE FROM regression_alerts WHERE incident=OLD.id;
END;
