-- Opt-in guard for Cloudflare's two-binding mode. Initialized explicitly
-- by the operator, never by telemetry, traffic, or the scheduled sweep.
CREATE TABLE workspace_scope (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  name TEXT NOT NULL CHECK (name IN ('production', 'staging'))
);
