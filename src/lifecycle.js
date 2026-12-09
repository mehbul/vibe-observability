import { randomBytes } from "node:crypto";
import { day, requireInput, shape } from "./model.js";

// Audit rows are created only by explicit operator actions. Telemetry never
// changes status. Sequence, not wall-clock ties, orders concurrent actions.
export function lifecycleRead(id, after, now) {
  return [
    [
      `SELECT revision,status,changed,release FROM incident_activity
      WHERE incident=? AND changed>? ORDER BY seq DESC LIMIT 12`,
      [id, after],
    ],
    [
      `WITH marker AS MATERIALIZED (
        SELECT status,changed FROM incident_activity WHERE incident=? AND changed>? ORDER BY seq DESC LIMIT 1
      ), anchor AS MATERIALIZED (
        SELECT id,service,release,occurred,received FROM events WHERE incident=? AND occurred>?
        ORDER BY occurred DESC,id LIMIT 1
      )
      SELECT d.release,d.previous_release AS previousRelease,d.occurred AS deployedAt,d.received
      FROM marker m CROSS JOIN anchor e CROSS JOIN signals d
      WHERE m.status='resolved' AND e.received>m.changed AND e.occurred>m.changed AND e.occurred<=?
        AND d.type='deployment' AND d.service=e.service AND d.occurred>m.changed AND d.occurred<=e.occurred
      ORDER BY d.occurred DESC,d.id LIMIT 2`,
      [id, after, id, after, now],
    ],
  ];
}

export function describeLifecycle(history, deploys, latest, anchor) {
  const entry = history[0];
  const [d, previous] = deploys;
  // Take the latest preceding activation BEFORE filtering by release. A
  // rollback, another release, clock tie or missing direct transition is not proof.
  const repeated =
    entry?.status === "resolved" &&
    d &&
    d.deployedAt !== previous?.deployedAt &&
    d.received > entry.changed &&
    d.deployedAt < latest.occurred &&
    d.previousRelease === entry.release &&
    d.release !== entry.release &&
    d.release === latest.release;
  return {
    status: entry?.status ?? "open",
    revision: entry?.revision ?? "initial",
    anchor,
    history: history.map(({ status, changed, release }) => ({
      status,
      changed,
      release,
    })),
    recurrence: repeated
      ? {
          ref: latest.ref,
          release: d.release,
          previousRelease: d.previousRelease,
          deployedAt: d.deployedAt,
          failedAt: latest.occurred,
        }
      : null,
  };
}

export function transitionPlan(id, value, options, now) {
  shape(value, ["status", "revision", "anchor"]);
  requireInput(
    ["open", "resolved"].includes(value.status) &&
      typeof value.revision === "string" &&
      /^(?:initial|[a-f0-9]{32})$/.test(value.revision) &&
      typeof value.anchor === "string" &&
      /^[a-f0-9]{64}$/.test(value.anchor),
    "Invalid incident transition.",
  );
  const after = now - (options.days ?? 7) * day;
  const revision = randomBytes(16).toString("hex");
  return {
    statements: [
      [
        `WITH latest AS MATERIALIZED (
       SELECT id,release,occurred FROM events WHERE incident=? AND occurred>? ORDER BY occurred DESC,id LIMIT 1
     ), prior AS MATERIALIZED (
       SELECT revision,status FROM incident_activity WHERE incident=? AND changed>? ORDER BY seq DESC LIMIT 1
     )
     INSERT INTO incident_activity(incident,revision,status,changed,release)
     SELECT ?,?,?,?,latest.release FROM latest LEFT JOIN prior ON 1
     WHERE latest.id=? AND latest.occurred<=?
       AND coalesce(prior.revision,'initial')=? AND coalesce(prior.status,'open')<>?
     RETURNING status,revision`,
        [
          id,
          after,
          id,
          after,
          id,
          revision,
          value.status,
          now,
          value.anchor,
          now,
          value.revision,
          value.status,
        ],
      ],
      [
        "SELECT id FROM incident_catalog WHERE id=? AND lastSeen>?",
        [id, after],
      ],
    ],
    result([rows, exists]) {
      requireInput(exists.length, "Incident unavailable or expired.", 404);
      requireInput(
        rows.length,
        "Incident changed or is already in that state. Refresh before trying again.",
        409,
      );
      return rows[0];
    },
  };
}
