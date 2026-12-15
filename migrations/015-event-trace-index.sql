-- Bound exact, scoped trace joins without a scan over retained events.
CREATE INDEX event_trace_incident ON events(trace, occurred DESC, incident);
