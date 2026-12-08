CREATE TABLE storage_meter (id INTEGER PRIMARY KEY CHECK (id=1), used INTEGER NOT NULL) STRICT;
INSERT INTO storage_meter SELECT 1, count(*) FROM events;
CREATE TRIGGER meter_new_event AFTER INSERT ON events BEGIN
  INSERT INTO intake_budget(bucket,used) VALUES (CAST(NEW.received/86400000 AS INTEGER),1)
    ON CONFLICT(bucket) DO UPDATE SET used=used+1;
  UPDATE storage_meter SET used=used+1 WHERE id=1;
END;
CREATE TRIGGER meter_expired_event AFTER DELETE ON events BEGIN
  UPDATE storage_meter SET used=used-1 WHERE id=1;
END;
