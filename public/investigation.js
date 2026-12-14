// Shared by the web UI, API, replay and MCP. Analysis only consumes this snapshot.
export const questionLimit = 240;

export function validQuestion(value) {
  return (
    typeof value === "string" &&
    value.length <= questionLimit &&
    !/[\u0000-\u001f\u007f]/.test(value)
  );
}

const topics = [
  [
    "timing",
    /\b(slow\w*|fast\w*|long\w*|latenc\w*|duration\w*|timing|performance|span\w*|stage\w*|bottleneck\w*)\b/i,
  ],
  [
    "release",
    /\b(release\w*|deploy\w*|rollout\w*|version\w*|regress\w*|chang\w*|before|after)\b/i,
  ],
  ["logs", /\b(logs?|warn\w*|codes?|messages?|context)\b/i],
  ["baseline", /\b(success\w*|baseline|compar\w*)\b/i],
  [
    "coverage",
    /\b(limit\w*|missing|coverage|uncertain\w*|sample\w*|enough|rate\w*|how many)\b/i,
  ],
];
const summaryTerms =
  /\b(summary|summari[sz]e|explain|happened|fail\w*|cause\w*|why|error\w*|incident|symptom\w*|evidence)\b/i;
const topicNames = {
  timing: "Request timing",
  release: "Release comparison",
  logs: "Correlated logs",
  baseline: "Successful-request comparison",
  coverage: "Sample coverage",
};

function limited(focus, text) {
  return {
    focus,
    observations: [],
    hypotheses: [],
    limits: [{ text, refs: [] }],
  };
}

export function investigate(events, context = [], question = "") {
  if (!validQuestion(question))
    return limited(
      "Question unavailable",
      "Use a single question of up to 240 characters.",
    );
  if (!events.length)
    return limited(
      "Incident summary",
      "No failure evidence is available in this snapshot.",
    );
  if (events.length > 12 || context.length > 6)
    return limited(
      "Evidence unavailable",
      "The snapshot exceeds the investigation budget.",
    );

  const sources = [...events, ...context];
  const refs = new Set(sources.map((e) => e.ref));
  if (
    refs.size !== sources.length ||
    events.some((e, i) => e.ref !== "E" + (i + 1)) ||
    context.some(
      (c) =>
        !{ deployment: /^D1$/, success: /^S1$/, log: /^L[1-4]$/ }[c.type]?.test(
          c.ref,
        ),
    )
  )
    return limited(
      "Evidence unavailable",
      "The snapshot contains inconsistent evidence references. Refresh the incident.",
    );

  const input = question.trim();
  const requested = [
    ...new Set(
      [...input.matchAll(/\bE\d+\b/gi)].map((m) => m[0].toUpperCase()),
    ),
  ];
  if (requested.length > 1)
    return limited(
      "Request comparison",
      "Choose one request reference per question. Timing comparisons already include the fastest and slowest sampled failures.",
    );
  const event = requested.length
    ? events.find((e) => e.ref === requested[0])
    : events[0];
  if (!event)
    return limited(
      "Request unavailable",
      "That request reference is outside the displayed snapshot.",
    );
  const chosen = topics
    .filter(([, regex]) => regex.test(input))
    .map(([name]) => name);
  const summary =
    !chosen.length && (!input || summaryTerms.test(input) || requested.length);
  if (!summary && !chosen.length)
    return limited(
      "Question outside scope",
      "Ask about request timing, releases, correlated logs, successful requests or sample coverage.",
    );
  const wants = (topic) => summary || chosen.includes(topic);
  const focus =
    (summary
      ? "Incident summary"
      : chosen.map((t) => topicNames[t]).join(" + ")) +
    (requested.length ? " · " + event.ref : "");
  const observations = [],
    hypotheses = [],
    limits = [];
  function add(to, text, ...evidence) {
    to.push({ text, refs: [...new Set(evidence.map((e) => e.ref))] });
  }
  const newest = events[0],
    isLatest = event === newest;
  if (summary || wants("timing"))
    add(
      observations,
      `The request returned HTTP ${event.status} after ${event.duration} ms on ${event.release}.`,
      event,
    );

  if (wants("timing")) {
    const span = event.spans.reduce(
      (found, s) =>
        s.outcome === "error" && (!found || s.durationMs > found.durationMs)
          ? s
          : found,
      null,
    );
    if (span) {
      add(
        observations,
        `The ${span.stage} span recorded an error and lasted ${span.durationMs} ms.`,
        event,
      );
      add(
        hypotheses,
        `The ${span.stage} stage may contribute to this failure. A successful trace with child spans could help isolate that stage.`,
        event,
      );
    } else {
      add(
        limits,
        "No failed child span identifies a failing stage in this request.",
        event,
      );
    }
    if (chosen.includes("timing") && events.length > 1) {
      const fastest = events.reduce((a, b) =>
        b.duration < a.duration ? b : a,
      );
      const slowest = events.reduce((a, b) =>
        b.duration > a.duration ? b : a,
      );
      add(
        observations,
        `Sampled failure durations range from ${fastest.duration} to ${slowest.duration} ms.`,
        fastest,
        slowest,
      );
    }
  }
  if (wants("release")) {
    const deploy = isLatest && context.find((c) => c.type === "deployment");
    if (deploy) {
      const seconds = Math.round((event.occurred - deploy.occurred) / 1000);
      add(
        observations,
        `The recorded deployment moved ${deploy.service} from ${deploy.previousRelease} to ${deploy.release}. This failure on ${event.release} followed it by ${seconds} seconds.`,
        deploy,
        event,
      );
      const prior = events.find(
        (e) =>
          e.occurred < deploy.occurred && e.release === deploy.previousRelease,
      );
      if (prior) {
        add(
          observations,
          `Before that deployment, a failure on ${prior.release} returned HTTP ${prior.status} in ${prior.duration} ms. The selected failure returned HTTP ${event.status} in ${event.duration} ms.`,
          prior,
          deploy,
          event,
        );
      } else {
        add(
          limits,
          `The selected failure sample contains no pre-deployment comparator on ${deploy.previousRelease}.`,
          deploy,
        );
      }
      add(
        limits,
        "Timing establishes sequence. Attribution requires a comparison with successful traffic or independent release evidence.",
        deploy,
        event,
      );
    } else {
      add(
        limits,
        isLatest
          ? "No matching deployment marker was supplied for the preceding 24 hours."
          : "Deployment lookup covers the newest sampled failure only.",
        event,
      );
    }
    const different = events.find((e) => e.release !== event.release);
    if (different)
      add(
        observations,
        `This failure group includes requests on both ${event.release} and ${different.release}.`,
        event,
        different,
      );
  }
  if (wants("logs")) {
    const logs = isLatest ? context.filter((c) => c.type === "log") : [];
    for (const log of logs)
      add(
        observations,
        `A ${log.severity} log in ${log.stage} recorded ${log.code} on this request's trace.`,
        log,
        event,
      );
    if (!logs.length)
      add(
        limits,
        isLatest
          ? "No correlated log was supplied for this trace within the five-minute window."
          : "Log correlation covers the newest sampled failure only.",
        event,
      );
  }
  const success = isLatest && context.find((c) => c.type === "success");
  if (wants("baseline") || wants("timing")) {
    if (success)
      add(
        observations,
        `A sampled request on the same service, route, method and release returned HTTP ${success.status} in ${success.duration} ms. The selected failure took ${event.duration} ms.`,
        success,
        event,
      );
    else
      add(
        limits,
        isLatest
          ? "No matching successful request was retained in the preceding hour."
          : "Successful-request comparison covers the newest sampled failure only.",
        event,
      );
  }
  add(
    limits,
    `This snapshot contains ${events.length} failed request${events.length === 1 ? "" : "s"}. It cannot establish a population failure rate or typical successful-request latency.`,
  );
  if (chosen.includes("coverage"))
    add(
      observations,
      `The snapshot includes ${events.length} failed request${events.length === 1 ? "" : "s"}, ${context.filter((c) => c.type === "log").length} correlated logs, ${context.filter((c) => c.type === "deployment").length} deployment markers and ${context.filter((c) => c.type === "success").length} successful requests.`,
      ...sources,
    );

  // Each factual observation and hypothesis must resolve to a rendered source.
  if (
    [...observations, ...hypotheses].some(
      (f) => !f.refs.length || f.refs.some((r) => !refs.has(r)),
    )
  )
    return limited(
      "Evidence unavailable",
      "The source references could not be verified. Refresh the incident.",
    );
  return { focus, observations, hypotheses, limits };
}

// Portable local proof envelope. A matching report is operator-supplied, not
// authenticated or executed by the workspace.
const proofHex = (value, length) => typeof value === "string" &&
  value.length === length && /^[0-9a-f]+$/.test(value);
const proofKeys = (o, keys) => o && typeof o === "object" && !Array.isArray(o) &&
  Object.keys(o).length === keys.length && keys.every(k => Object.hasOwn(o,k));
export const localProofLimit = 8192;
export const validLocalFixPath = path => typeof path === "string" && path.length<=100 &&
  /^\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+$/.test(path);
const localFixScalar = value => value===null || typeof value==="boolean" || Number.isFinite(value) ||
  (typeof value==="string" && value.length<=120 && /^[ -~]*$/.test(value));
const fixExpectation = value => proofKeys(value,["status","value"]) && Number.isInteger(value.status) &&
  value.status>=200 && value.status<=599 && !(value.status>=300 && value.status<400) && localFixScalar(value.value);
export function validLocalFixCase(spec) {
  return !!(proofKeys(spec,["path","field","reproduces","fixed"]) && validLocalFixPath(spec.path) &&
    typeof spec.field==="string" && /^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/.test(spec.field) &&
    fixExpectation(spec.reproduces) && fixExpectation(spec.fixed) &&
    (spec.reproduces.status!==spec.fixed.status || spec.reproduces.value!==spec.fixed.value));
}
// Both the local CLI and browser hash the exact serialized reviewed case.
export async function localFixCaseDigest(spec) {
  if (!validLocalFixCase(spec)) throw new Error("Invalid local fix case.");
  const bytes=await globalThis.crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(spec)));
  return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,"0")).join("");
}
export function validFixBinding(b) {
  return !!(proofKeys(b, ["incident", "evidenceVersion", "repository", "badRevision"]) &&
    proofHex(b.incident, 24) && proofHex(b.evidenceVersion, 64) && proofHex(b.badRevision, 40) &&
    typeof b.repository === "string" && b.repository.length <= 140 &&
    /^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(b.repository));
}

export function fixBinding(detail) {
  const source = detail.sources?.find(s => s.ref === "E1");
  if (!source || source.fictional) return null;
  const outcome = {
    incident: detail.id, evidenceVersion: detail.evidenceVersion,
    repository: source.repository, badRevision: source.commit,
  };
  return validFixBinding(outcome) ? outcome : null;
}

export function matchesFixReport(report, binding) {
  if (!validFixBinding(binding) ||
      !proofKeys(report, ["type","binding","candidateRevision","caseSha256","state","baseline","candidate"]) ||
      report.type !== "vibe-local-fix-report/v1" || !validFixBinding(report.binding) ||
      !proofHex(report.candidateRevision,40) || report.candidateRevision === binding.badRevision ||
      !proofHex(report.caseSha256,64) ||
      !Object.keys(binding).every(key => binding[key] === report.binding[key]))
    return false;
  if (report.baseline === "matched")
    return (report.state === "passed" && report.candidate === "matched") ||
      (report.state === "failed" && report.candidate === "different") ||
      (report.state === "unverified" && report.candidate === "unverified");
  return report.state === "unverified" && report.candidate === "not_run" &&
    ["different","unverified"].includes(report.baseline);
}
