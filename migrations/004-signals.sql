CREATE TABLE signals (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('log','deployment','success')),
  service TEXT NOT NULL, release TEXT NOT NULL,
  trace TEXT, stage TEXT, severity TEXT, code TEXT, previous_release TEXT,
  route TEXT, method TEXT, status INTEGER, duration INTEGER,
  occurred INTEGER NOT NULL, received INTEGER NOT NULL, digest TEXT NOT NULL
) STRICT;

CREATE INDEX log_context ON signals(trace,service,release,occurred DESC,id) WHERE type='log';
CREATE INDEX deploy_context ON signals(service,occurred DESC,id) WHERE type='deployment';
CREATE INDEX success_context ON signals(service,release,route,method,occurred DESC,id) WHERE type='success';
CREATE INDEX signal_expiry ON signals(occurred);

CREATE TRIGGER meter_new_signal AFTER INSERT ON signals BEGIN
  INSERT INTO intake_budget(bucket,used) VALUES (CAST(NEW.received/86400000 AS INTEGER),1)
    ON CONFLICT(bucket) DO UPDATE SET used=used+1;
  UPDATE storage_meter SET used=used+1 WHERE id=1;
END;
CREATE TRIGGER meter_expired_signal AFTER DELETE ON signals BEGIN
  UPDATE storage_meter SET used=used-1 WHERE id=1;
END;
