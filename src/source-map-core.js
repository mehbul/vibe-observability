import { parseOwners } from "./ownership.js";
import { cases, methods, stages } from "./model.js";

const repositoryPattern =
  /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_][a-z0-9_.-]{0,99}$/i;
const commitPattern = /^(?!0+$)[a-f0-9]{40}$/;
const segmentPattern = /^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,63}$/;
const key = (...parts) => JSON.stringify(parts);
const matches = (value, pattern) =>
  typeof value === "string" && pattern.test(value);

function valid(condition) {
  if (!condition) throw new Error("Invalid source map configuration.");
}
function shape(value, required, optional = []) {
  valid(value && typeof value === "object" && !Array.isArray(value));
  valid(
    required.every((field) => Object.hasOwn(value, field)) &&
      Object.keys(value).every(
        (field) => required.includes(field) || optional.includes(field),
      ),
  );
}

export function parseSourceMap(raw, catalog, fictional = false, limitBytes = 65_536) {
  valid(typeof raw === "string" && new TextEncoder().encode(raw).length <= limitBytes);
  const releases = JSON.parse(raw);
  valid(Array.isArray(releases) && releases.length <= 128);
  const mapped = new Map();
  for (const entry of releases) {
    shape(entry, ["service", "release", "repository", "commit"], ["locations","codeowners"]);
    const { service, release, repository, commit, locations = [] } = entry;
    const releaseKey = key(service, release);
    valid(
      catalog.services.includes(service) &&
        catalog.releases.includes(release) &&
        !mapped.has(releaseKey) &&
        matches(repository, repositoryPattern) &&
        matches(commit, commitPattern),
    );
    valid(Array.isArray(locations) && locations.length <= 32);
    const spans = new Map();
    for (const location of locations) {
      shape(location, ["route", "method", "kind", "stage", "path"], ["line"]);
      const { route, method, kind, stage, path, line } = location;
      valid(
        catalog.routes.includes(route) &&
          methods.includes(method) &&
          typeof kind === "string" &&
          Object.hasOwn(cases, kind) &&
          stages.includes(stage),
      );
      const spanKey = key(route, method, kind, stage);
      valid(
        !spans.has(spanKey) &&
          typeof path === "string" &&
          path.length <= 192 &&
          path.split("/").every((segment) => matches(segment, segmentPattern)),
      );
      valid(
        line === undefined ||
          (Number.isInteger(line) && line >= 1 && line <= 999_999),
      );
      spans.set(spanKey, {
        stage,
        path,
        ...(line === undefined ? {} : { line }),
      });
    }
    mapped.set(releaseKey, { repository, commit, spans, ...(entry.codeowners !== undefined ? { owners: parseOwners(entry.codeowners) } : {}) });
  }
  return { mapped, fictional };
}

export function sourceConnections(detail, sourceMap) {
  if (!sourceMap) return {};
  const { mapped, fictional } = sourceMap;
  const evidence = [
    ...detail.events,
    ...detail.context.filter((item) => item.type === "deployment"),
  ];
  return {
    sources: evidence.map((item) => {
      const entry = mapped.get(key(item.service, item.release));
      const { ref } = item;
      if (!entry) return { ref, status: "unknown" };
      const { repository, commit, spans } = entry;
      const candidates = [
        ...new Set(
          item.spans
            ?.filter((span) => span.outcome === "error")
            .map((span) => span.stage),
        ),
      ]
        .map((stage) =>
          spans.get(key(item.route, item.method, item.kind, stage)),
        )
        .filter(Boolean);
      const location = candidates.length === 1 ? candidates[0] : null;
      const base = "https://github.com/" + repository;
      const prior =
        item.type === "deployment"
          ? mapped.get(key(item.service, item.previousRelease))
          : null;
      const releaseDiff =
        prior &&
        prior.repository.toLowerCase() === repository.toLowerCase() &&
        prior.commit !== commit
          ? {
              previousRelease: item.previousRelease,
              release: item.release,
              previousCommit: prior.commit,
              ...(fictional ? {} : { href: `${base}/compare/${prior.commit}..${commit}` }),
            }
          : null;
      const href = location
        ? `${base}/blob/${commit}/${location.path}${location.line ? `#L${location.line}` : ""}`
        : `${base}/commit/${commit}`;
      return {
        ref,
        status: location ? "exact_mapping" : "configured_commit",
        repository,
        commit,
        ...(location ? { location } : {}),
        ...(releaseDiff ? { releaseDiff } : {}),
        ...(fictional ? { fictional: true } : { href }),
      };
    }),
  };
}
