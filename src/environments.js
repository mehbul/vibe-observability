// Scope comes only from the configured endpoint, never a telemetry label.
// The original URL remains the default namespace for existing integrations.
export const stagingPrefix = "/env/staging";
export const environmentPaths = Object.freeze({
  production: "/",
  staging: stagingPrefix + "/",
});
export function routeScope(path, staged) {
  if (!path.startsWith("/env/"))
    return { path, environment: staged ? "production" : null };
  if (staged && path.startsWith(stagingPrefix + "/"))
    return { path: path.slice(stagingPrefix.length), environment: "staging" };
  return null;
}
export function scopedMetadata(environment) {
  return environment ? { environment, environmentPaths } : {};
}
export function assertScopeTokens(...tokens) {
  const configured = tokens.filter((value) => value !== undefined);
  if (new Set(configured).size !== configured.length)
    throw new Error("Environment credentials must not be shared.");
}
export function environmentChallenge(environment, fallback) {
  return environment
    ? `Basic realm="Vibe ${environment}", charset="UTF-8"`
    : fallback;
}
