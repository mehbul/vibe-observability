CREATE TABLE incident_catalog (
  id TEXT PRIMARY KEY, service TEXT NOT NULL, route TEXT NOT NULL,
  method TEXT NOT NULL, kind TEXT NOT NULL, count INTEGER NOT NULL,
  firstSeen INTEGER NOT NULL, lastSeen INTEGER NOT NULL
) STRICT;
CREATE INDEX catalog_recency ON incident_catalog(lastSeen DESC, id DESC);
CREATE TABLE failure_hours (
  hour INTEGER PRIMARY KEY, n INTEGER NOT NULL
) STRICT;

INSERT INTO incident_catalog
SELECT incident, service, route, method, kind, count(*), min(occurred), max(occurred)
FROM events GROUP BY incident;
INSERT INTO failure_hours SELECT occurred/3600000, count(*) FROM events GROUP BY occurred/3600000;

CREATE TRIGGER catalog_new_event AFTER INSERT ON events BEGIN
  INSERT INTO incident_catalog VALUES (
    NEW.incident, NEW.service, NEW.route, NEW.method, NEW.kind, 1, NEW.occurred, NEW.occurred
  ) ON CONFLICT(id) DO UPDATE SET count=count+1,
    firstSeen=min(firstSeen,NEW.occurred), lastSeen=max(lastSeen,NEW.occurred);
  INSERT INTO failure_hours VALUES (NEW.occurred/3600000,1)
    ON CONFLICT(hour) DO UPDATE SET n=n+1;
END;
CREATE TRIGGER catalog_expired_event AFTER DELETE ON events BEGIN
  DELETE FROM incident_catalog WHERE id=OLD.incident AND count=1;
  UPDATE incident_catalog SET count=count-1,
    firstSeen=CASE WHEN firstSeen=OLD.occurred THEN
      (SELECT min(occurred) FROM events WHERE incident=OLD.incident) ELSE firstSeen END,
    lastSeen=CASE WHEN lastSeen=OLD.occurred THEN
      (SELECT max(occurred) FROM events WHERE incident=OLD.incident) ELSE lastSeen END
    WHERE id=OLD.incident;
  DELETE FROM failure_hours WHERE hour=OLD.occurred/3600000 AND n=1;
  UPDATE failure_hours SET n=n-1 WHERE hour=OLD.occurred/3600000;
END;
