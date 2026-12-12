-- Timing is captured only for accepted OTLP records. No original span IDs or names.
ALTER TABLE events ADD COLUMN span_key TEXT;
ALTER TABLE events ADD COLUMN parent_key TEXT;
ALTER TABLE events ADD COLUMN start_us INTEGER;
ALTER TABLE events ADD COLUMN end_us INTEGER;
ALTER TABLE signals ADD COLUMN span_key TEXT;
ALTER TABLE signals ADD COLUMN parent_key TEXT;
ALTER TABLE signals ADD COLUMN start_us INTEGER;
ALTER TABLE signals ADD COLUMN end_us INTEGER;
CREATE INDEX trace_events ON events(trace,occurred,id) WHERE span_key IS NOT NULL;
CREATE INDEX trace_successes ON signals(trace,occurred,id) WHERE type='success' AND span_key IS NOT NULL;
CREATE INDEX trace_logs ON signals(trace,occurred,id) WHERE type='log';
CREATE TABLE trace_segments (
  id TEXT PRIMARY KEY, trace TEXT NOT NULL, span_key TEXT NOT NULL, parent_key TEXT,
  start_us INTEGER NOT NULL, end_us INTEGER NOT NULL, occurred INTEGER NOT NULL,
  service TEXT NOT NULL, release TEXT NOT NULL, role TEXT NOT NULL, stage TEXT,
  received INTEGER NOT NULL, digest TEXT NOT NULL
) STRICT;
CREATE INDEX trace_segment_time ON trace_segments(trace,occurred,id);
CREATE INDEX trace_segment_expiry ON trace_segments(occurred);
CREATE TRIGGER meter_new_segment AFTER INSERT ON trace_segments BEGIN
  INSERT INTO intake_budget(bucket,used) VALUES (CAST(NEW.received/86400000 AS INTEGER),1)
    ON CONFLICT(bucket) DO UPDATE SET used=used+1;
  UPDATE storage_meter SET used=used+1 WHERE id=1;
END;
CREATE TRIGGER meter_expired_segment AFTER DELETE ON trace_segments BEGIN
  UPDATE storage_meter SET used=used-1 WHERE id=1;
END;
