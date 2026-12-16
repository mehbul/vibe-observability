-- Only four environment-scoped receipt minutes, not payloads, request IDs or rates.
CREATE TABLE telemetry_receipts (
  channel TEXT PRIMARY KEY CHECK (channel IN ('failures','logs','traces','traffic')),
  minute INTEGER CHECK (minute >= 0)
) STRICT;

INSERT INTO telemetry_receipts VALUES
  ('failures', (SELECT MAX(received) / 60000 FROM events)),
  ('logs', (SELECT MAX(received) / 60000 FROM signals WHERE type='log')),
  ('traces', (SELECT MAX(received) / 60000 FROM (
    SELECT MAX(received) AS received FROM events WHERE span_key IS NOT NULL
    UNION ALL SELECT MAX(received) FROM signals WHERE type='success' AND span_key IS NOT NULL
    UNION ALL SELECT MAX(received) FROM trace_segments
  ))),
  ('traffic', (SELECT MAX(received) / 60000 FROM release_traffic));

CREATE TRIGGER receipt_new_failure AFTER INSERT ON events BEGIN
  UPDATE telemetry_receipts SET minute=NEW.received / 60000
    WHERE (channel='failures' OR (channel='traces' AND NEW.span_key IS NOT NULL))
      AND (minute IS NULL OR minute<NEW.received / 60000);
END;

CREATE TRIGGER receipt_new_signal AFTER INSERT ON signals BEGIN
  UPDATE telemetry_receipts SET minute=NEW.received / 60000
    WHERE ((channel='logs' AND NEW.type='log') OR
      (channel='traces' AND NEW.type='success' AND NEW.span_key IS NOT NULL))
      AND (minute IS NULL OR minute<NEW.received / 60000);
END;

CREATE TRIGGER receipt_new_segment AFTER INSERT ON trace_segments BEGIN
  UPDATE telemetry_receipts SET minute=NEW.received / 60000
    WHERE channel='traces' AND (minute IS NULL OR minute<NEW.received / 60000);
END;

CREATE TRIGGER receipt_new_traffic AFTER INSERT ON release_traffic BEGIN
  UPDATE telemetry_receipts SET minute=NEW.received / 60000
    WHERE channel='traffic' AND (minute IS NULL OR minute<NEW.received / 60000);
END;
