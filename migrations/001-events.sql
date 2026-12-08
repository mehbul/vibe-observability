CREATE TABLE events (
  id TEXT PRIMARY KEY, incident TEXT NOT NULL, trace TEXT NOT NULL, service TEXT NOT NULL,
  route TEXT NOT NULL, kind TEXT NOT NULL, release TEXT NOT NULL, method TEXT NOT NULL,
  status INTEGER NOT NULL, duration INTEGER NOT NULL, spans TEXT NOT NULL,
  occurred INTEGER NOT NULL, received INTEGER NOT NULL, digest TEXT NOT NULL
) STRICT;
CREATE INDEX incident_time ON events(incident, occurred DESC, id);
CREATE INDEX occurred_time ON events(occurred);

CREATE TABLE intake_budget (bucket INTEGER PRIMARY KEY, used INTEGER NOT NULL) STRICT;
