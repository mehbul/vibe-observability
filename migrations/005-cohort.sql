CREATE INDEX incident_release_time ON events(incident, release, occurred DESC, id);
