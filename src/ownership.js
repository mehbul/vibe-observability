import { randomBytes } from "node:crypto";
import { day, shape, requireInput } from "./model.js";

const handle = /^@[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?(?:\/[a-z0-9][a-z0-9_-]{0,62})?$/i;
const fail = () => { throw new Error("Unsupported CODEOWNERS snapshot. See docs/github-triage.md."); };

// Review the complete snapshot or fail closed. Ignoring an unsupported later
// rule could incorrectly suggest an earlier, broader owner. No GitHub lookup.
export function parseOwners(raw) {
  if (typeof raw !== "string" || raw.length > 8192) fail();
  const rules = [], lines = raw.split(/\r?\n/);
  if (lines.length > 128) fail();
  for (const [i, text] of lines.entries()) {
    const line = text.trim().replace(/(^|[ \t])#.*$/, "").trim();
    if (!line) continue;
    const [pattern, ...owners] = line.split(/[ \t]+/);
    if (!/^[a-zA-Z0-9_.*/?-]{1,192}$/.test(pattern) || owners.length > 8 || owners.some((v) => !handle.test(v))) fail();
    const directory = pattern.endsWith("/");
    const parts = pattern.replace(/^\//, "").replace(/\/$/, "").split("/");
    if (parts.some(p => !p || p === "." || p === ".." || (p.includes("**") && p !== "**"))) fail();
    rules.push({ parts, directory, anywhere: !pattern.startsWith("/") && parts.length === 1, owners: [...new Set(owners)], line: i+1 });
  }
  return rules;
}

// Dynamic programming keeps repeated * bounded by pattern length × path length.
function segment(pattern, value) {
  let previous = Array(value.length+1).fill(false);
  previous[0] = true;
  for (const token of pattern) {
    const next = Array(value.length+1).fill(false);
    if (token === "*") next[0] = previous[0];
    for (let j=1; j<=value.length; j++)
      next[j] = token === "*" ? previous[j] || next[j-1] :
        (token === "?" || token === value[j-1]) && previous[j-1];
    previous = next;
  }
  return previous[value.length];
}

function matches(rule, path) {
  const names = path.split("/");
  // A trailing slash describes directories; a fully literal terminal component
  // also names a directory when that component precedes the file.
  const last = rule.parts.at(-1);
  const mayDescend = rule.directory || !/[?*]/.test(last);
  const accepted = consumed => rule.directory ? consumed < names.length :
    consumed === names.length || (mayDescend && consumed < names.length);
  if (rule.anywhere)
    return names.some((name, i) => accepted(i + 1) && segment(last, name));
  let next = new Set([0]);
  for (const [i, part] of rule.parts.entries()) {
    const before = next; next = new Set();
    for (const j of before) {
      if (part === "**") {
        // A trailing "/**" means *inside* the preceding directory.
        for (let k = j + (i === rule.parts.length-1 ? 1 : 0); k <= names.length; k++) next.add(k);
      } else if (j < names.length && segment(part, names[j])) next.add(j+1);
    }
  }
  return [...next].some(accepted);
}

export function findOwners(rules, path) {
  if (!rules || !path) return null;
  for (let i=rules.length-1;i>=0;i--)
    if (matches(rules[i], path)) return { line: rules[i].line, handles: rules[i].owners };
  return null;
}

export function mappedEntry(map, event) {
  return map?.mapped.get(JSON.stringify([event.service, event.release]));
}

export async function githubTriage(detail, sourceMap, sources, execute) {
  const event = detail.events[0], src = sources?.find(s => s.ref === event.ref);
  if (!src?.repository || !sourceMap) return {};
  const entry = mappedEntry(sourceMap, event);
  if (!entry || entry.repository.toLowerCase() !== src.repository.toLowerCase() || entry.commit !== src.commit) return {};
  const match = findOwners(entry.owners, src.location?.path);
  const [stored] = sourceMap.fictional ? [] : await execute({
    statements: [["SELECT revision,repository,number FROM incident_issue WHERE incident=?", [detail.id]]],
    result: ([rows]) => rows,
  });
  const number = stored?.repository === src.repository.toLowerCase() ? stored.number : null;
  return { github: {
    repository: src.repository, ref: event.ref, commit: src.commit,
    ...(sourceMap.fictional ? { fictional: true } : {}),
    ...(match ? { codeowners: match } : {}),
    issue: number ? { number, href: "https://github.com/" + src.repository + "/issues/" + number } : null,
    revision: stored?.revision ?? "initial",
  } };
}

// The client submits the approved repository shown on screen, never a URL.
// Compare both the latest authoritative event and the previous issue revision
// inside the write transaction. A stale UI must not redirect or overwrite a link.
export async function editIssue(id, value, map, options, now, execute) {
  shape(value, ["repository", "number", "revision", "anchor"]);
  requireInput(typeof value.repository === "string" && value.repository.length <= 140 &&
    (value.number === null || (Number.isSafeInteger(value.number) && value.number >= 1 && value.number <= 2147483647)) &&
    typeof value.anchor === "string" && /^[a-f0-9]{64}$/.test(value.anchor) &&
    typeof value.revision === "string" && /^(?:initial|[a-f0-9]{32})$/.test(value.revision),
    "Invalid GitHub issue reference.");
  const after = now - options.days * day;
  const [latest] = await execute({
    statements: [["SELECT id,service,release FROM events WHERE incident=? AND occurred>? ORDER BY occurred DESC,id LIMIT 1", [id,after]]],
    result: ([rows]) => rows,
  });
  requireInput(latest, "Incident unavailable or expired.", 404);
  const repository = mappedEntry(map, latest)?.repository;
  requireInput(!map?.fictional && repository && repository === value.repository && latest.id === value.anchor,
    "Source mapping or incident changed. Refresh first.", 409);
  const revision = randomBytes(16).toString("hex"), repo = repository.toLowerCase();
  return execute({
    statements: [[
      `INSERT INTO incident_issue(incident,revision,repository,number)
       SELECT ?,?,?,? WHERE (SELECT id FROM events WHERE incident=? AND occurred>? ORDER BY occurred DESC,id LIMIT 1)=?
       AND coalesce((SELECT revision FROM incident_issue WHERE incident=?),'initial')=?
       AND (? IS NOT NULL OR EXISTS(SELECT 1 FROM incident_issue WHERE incident=? AND repository=? AND number IS NOT NULL))
       ON CONFLICT(incident) DO UPDATE SET revision=excluded.revision,repository=excluded.repository,number=excluded.number
       RETURNING revision`,
      [id,revision,repo,value.number,id,after,value.anchor,id,value.revision,value.number,id,repo],
    ]],
    result: ([rows]) => {
      requireInput(rows.length, "Issue link or incident changed. Refresh first.", 409);
      return { revision, number: value.number };
    },
  }, true);
}
