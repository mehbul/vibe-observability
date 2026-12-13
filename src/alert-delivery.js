import { requireInput, day } from "./model.js";
import { writer } from "./access.js";

export const deliveryPath = "/api/v1/alerts/delivery";
export const deliveryLimit = 256;
export const deliveryWindowMs = day;

export function deliveryToken(token, ...otherTokens) {
  if (token !== undefined &&
      (typeof token !== "string" || !/^[!-~]{32,256}$/.test(token) || otherTokens.includes(token)))
    throw new Error("Use a distinct VIBE_ALERT_FEED_TOKEN of 32–256 printable characters.");
  return token;
}

export function authorizeDelivery(token, header, browser) {
  requireInput(Boolean(token), "Resource unavailable.", 404);
  requireInput(!browser, "Use the server-side alert relay.", 403);
  writer(header, token, "Alert feed");
}

export function deliveryPlan(options, now, environment) {
  // No payload column: neither this credential nor the destination sees labels,
  // deploy identifiers, request counts, telemetry, or evidence links.
  return {
    statements: [[`SELECT id,incident,kind,observed AS detectedAt FROM regression_alerts
      WHERE support_from>? AND observed>? AND observed<=?
      ORDER BY observed,id LIMIT ?`,
    [now-options.days*day,now-deliveryWindowMs,now,deliveryLimit]]],
    result: ([alerts]) => ({version:1, environment:environment ?? "workspace", alerts}),
  };
}
