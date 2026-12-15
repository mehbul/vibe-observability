import { credentials, writer } from "./access.js";
import { hash, requireInput, shape } from "./model.js";
import { sourceConnections } from "./source-map-core.js";

const repo = /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_][a-z0-9_.-]{0,99}$/i;
export const sha = /^(?!0{40}$)[0-9a-f]{40}$/;
export function allowedFile(path) {
  return typeof path === "string" && path.length <= 192 && /\.(?:[cm]?js|[cm]?ts|jsx|tsx)$/.test(path)
    && path.split("/").every(p => /^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,63}$/.test(p) && p !== "node_modules");
}
export const frameKey = (service, release, commit, path) => hash(JSON.stringify(["vibe.frame.v1", service, release, commit, path]));
export const frameSlot = Symbol("private registered frame");
export function deployConfig(env, catalog) {
  const { VIBE_DEPLOY_TOKEN: token, VIBE_DEPLOY_SERVICE: service, VIBE_DEPLOY_REPOSITORY: repository } = env;
  if ([token, service, repository].every(x => x === undefined)) return null;
  if (typeof token !== "string" || !/^[!-~]{32,256}$/.test(token) || token === env.VIBE_OPERATOR_TOKEN ||
      typeof repository !== "string" || !repo.test(repository) || !catalog.services.includes(service))
    throw new Error("Set a distinct deploy credential, a catalog service and a GitHub owner/repository for CI registration.");
  credentials(env.VIBE_READ_TOKEN, env.VIBE_INGEST_TOKEN, token);
  return { token, service, repository };
}
export function deployAccess(config, auth, browserRequest) {
  requireInput(config && !browserRequest, "Server-side CI registration is not enabled for this request.", 403);
  writer(auth, config.token, "Deploy");
}
const registryLimit = 128;
const warningRemaining = 16;
const archiveLimit = 4096; // Includes the active registrations.
const archiveWarning = 128;
const releaseLabel = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,47}$/;
// One bind for the allowlist even when it has 128 labels. Each membership
// lookup can use the service/release primary key rather than scanning history.
const activeCount = `SELECT COUNT(*) FROM ci_deployments
  WHERE service=? AND release IN (SELECT value FROM json_each(?))`;
const usage = "SELECT total FROM ci_registry_usage WHERE singleton=1";
const capacityParams = (scope, catalog) => [scope.service, JSON.stringify(catalog.releases)];

export function deployRegistryPlan(scope, catalog) {
  return {
    statements: [[`SELECT (${activeCount}) AS used,total FROM ci_registry_usage WHERE singleton=1`,capacityParams(scope,catalog)]],
    result: ([[row]]) => {
      const {used,total} = row, remaining = Math.max(0, registryLimit - used);
      const storageRemaining = Math.max(0,archiveLimit-total);
      return {used,limit:registryLimit,remaining,archived:total-used,total,storageLimit:archiveLimit,storageRemaining,
        state: !storageRemaining ? "storage_full" : !remaining ? "full" :
          storageRemaining<=archiveWarning ? "storage_near_capacity" : remaining<=warningRemaining ? "near_capacity" : "available"};
    },
  };
}

export function registrationPlan(body, scope, catalog) {
  shape(body, ["service", "release", "repository", "commit", "files"]);
  const { service, release, repository, commit } = body;
  requireInput(service === scope.service && repository === scope.repository, "Deployment scope does not match this credential.", 403);
  const eligible = catalog.releases.includes(release);
  requireInput(typeof release === "string" && releaseLabel.test(release) && typeof commit === "string" && sha.test(commit) &&
    Array.isArray(body.files) && body.files.length >= 1 && body.files.length <= 32, "Invalid release, commit or file manifest.");
  const seen = new Set();
  const files = body.files.map(f => {
    shape(f, ["path", "lines"]);
    requireInput(allowedFile(f.path) && !seen.has(f.path) && Number.isSafeInteger(f.lines) && f.lines > 0 && f.lines <= 999999, "Invalid manifest file.");
    seen.add(f.path);
    return { key: frameKey(service, release, commit, f.path), path: f.path, lines: f.lines };
  }).sort((a,b) => a.path < b.path ? -1 : 1);
  const encoded = JSON.stringify(files);
  return {
    statements: [
      [`INSERT INTO ci_deployments(service,release,repository,commit_sha,files)
        SELECT ?,?,?,?,? WHERE ?=1 AND (${usage})<? AND (${activeCount})<?
        ON CONFLICT(service,release) DO NOTHING RETURNING 1`,
        [service,release,repository,commit,encoded,eligible?1:0,archiveLimit,...capacityParams(scope,catalog),registryLimit]],
      ["SELECT repository,commit_sha,files FROM ci_deployments WHERE service=? AND release=?", [service,release]],
      [usage,[]],
    ],
    result: ([insert,[row],[count]]) => {
      requireInput(row || eligible, "Release is not in the active catalog.", 400);
      requireInput(row || (count && count.total < archiveLimit), "Deployment history is full. Back up before starting a new workspace.", 429);
      requireInput(row, "Active deployment registry is full. Rotate the release catalog.", 429);
      requireInput(row.repository === repository && row.commit_sha === commit && row.files === encoded, "Release is already registered with different provenance.", 409);
      return { registered:true, duplicate: !insert.length };
    }
  };
}

const sourceNextStep = Object.freeze({
  source_linked: "review_reported_line",
  mapping_not_configured: "check_source_configuration",
  build_not_registered: "register_observed_release",
  frame_unavailable: "check_frame_capture",
  source_unavailable: "review_source_setup",
});

// Describe only what the current read can establish about the newest request.
function withSourceDiagnosis(detail, result, sourceMap, scope, registrations) {
  const event=detail.events[0];
  if (event?.ref!=="E1" || sourceMap?.fictional) return result;
  const source=result.sources?.find(item=>item.ref==="E1");
  const inScope=scope?.service===event.service;
  let code;
  if (Number.isSafeInteger(source?.location?.line) && source.location.line>0) code="source_linked";
  else if (source?.reason==="conflicting_provenance") code="source_unavailable";
  else if (inScope && !registrations?.has(event.release) && !source?.commit) code="build_not_registered";
  else if (inScope && source?.status==="registered_commit") code="frame_unavailable";
  else if (source?.commit) code="source_unavailable";
  else code="mapping_not_configured";
  return {...result,sourceDiagnosis:{code,nextStep:sourceNextStep[code]}};
}

// Resolve within the current environment and the configured CI trust scope only.
// A separately authenticated operator mapping never silently overrules a conflict.
export async function incidentSources(detail, sourceMap, scope, execute) {
  const manual = sourceConnections(detail, sourceMap);
  if (!scope) return withSourceDiagnosis(detail, manual, sourceMap);
  const items = [...detail.events, ...detail.context.filter(v => v.type === "deployment")];
  const labels = [...new Set(items.filter(v => v.service === scope.service).flatMap(v => v.type === "deployment" ? [v.release, v.previousRelease] : [v.release]))];
  if (!labels.length) return withSourceDiagnosis(detail, manual, sourceMap, scope);
  const rows = await execute({
    statements: [["SELECT release,repository,commit_sha,files FROM ci_deployments WHERE service=? AND repository=? AND release IN ("+labels.map(()=>"?").join(",")+")", [scope.service,scope.repository,...labels]]],
    result: ([r]) => r
  });
  const matches = new Map(rows.map(r => [r.release, r]));
  const prior = (item, label) => sourceMap?.mapped.get(JSON.stringify([item.service,label]));
  const conflict = (registered, fallback) => fallback && (fallback.repository.toLowerCase() !== registered.repository.toLowerCase() || fallback.commit !== registered.commit_sha);
  const result = { sources: items.map((item, i) => {
    const unknown = {ref:item.ref,status:"unknown"};
    const row = item.service === scope.service ? matches.get(item.release) : null;
    if (!row) return manual.sources?.[i] ?? unknown;
    if (conflict(row, prior(item,item.release))) return {...unknown,reason:"conflicting_provenance"};
    const {repository, commit_sha:commit} = row;
    const base = "https://github.com/"+repository;
    let location;
    const value = item[frameSlot];
    if (value) {
      const [index,line] = value.split(":").map(Number);
      const file = JSON.parse(row.files)[index];
      if (file && Number.isSafeInteger(line) && line > 0 && line <= file.lines) location={path:file.path,line};
    }
    const previous = item.type === "deployment" && matches.get(item.previousRelease);
    const previousMap = item.type === "deployment" && prior(item,item.previousRelease);
    const from = previous ? (!conflict(previous,previousMap) && previous.commit_sha) :
      previousMap?.repository?.toLowerCase() === repository.toLowerCase() && previousMap.commit;
    return {ref:item.ref, status:location ? "reported_ci_frame" : "registered_commit", repository, commit,
      href: location ? base+"/blob/"+commit+"/"+location.path+"#L"+location.line : base+"/commit/"+commit,
      ...(location ? {location} : {}),
      ...(from && from !== commit ? {releaseDiff:{previousRelease:item.previousRelease,release:item.release,previousCommit:from,href:base+"/compare/"+from+".."+commit}} : {})
    };
  }) };
  return withSourceDiagnosis(detail, result, sourceMap, scope, matches);
}
