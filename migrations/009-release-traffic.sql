CREATE TABLE release_traffic (
  service TEXT NOT NULL, route TEXT NOT NULL, method TEXT NOT NULL, release TEXT NOT NULL,
  minute INTEGER NOT NULL CHECK (minute % 60000=0), coverage TEXT NOT NULL CHECK (coverage IN ('complete','partial')),
  requests INTEGER NOT NULL CHECK (requests BETWEEN 0 AND 1000000000),
  errors INTEGER NOT NULL CHECK (errors BETWEEN 0 AND requests),
  received INTEGER NOT NULL,
  PRIMARY KEY (service,route,method,release,minute)
) STRICT;
CREATE INDEX release_traffic_expiry ON release_traffic(minute);
CREATE TRIGGER meter_new_traffic AFTER INSERT ON release_traffic BEGIN
  INSERT INTO intake_budget(bucket,used) VALUES (CAST(NEW.received/86400000 AS INTEGER),1)
    ON CONFLICT(bucket) DO UPDATE SET used=used+1;
  UPDATE storage_meter SET used=used+1 WHERE id=1;
END;
CREATE TRIGGER meter_expired_traffic AFTER DELETE ON release_traffic BEGIN
  UPDATE storage_meter SET used=used-1 WHERE id=1;
END;
