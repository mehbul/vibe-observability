-- Keep complete immutable provenance; track total rows without scanning the archive
-- on each workspace read. The active set is derived from the current release catalog.
CREATE TABLE ci_registry_usage (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  total INTEGER NOT NULL CHECK(total>=0)
);
INSERT INTO ci_registry_usage SELECT 1,COUNT(*) FROM ci_deployments;
CREATE TRIGGER ci_registry_insert AFTER INSERT ON ci_deployments
BEGIN
  UPDATE ci_registry_usage SET total=total+1 WHERE singleton=1;
END;
CREATE TRIGGER ci_registry_delete AFTER DELETE ON ci_deployments
BEGIN
  UPDATE ci_registry_usage SET total=total-1 WHERE singleton=1;
END;
