import assert from "node:assert/strict";
import { once } from "node:events";
import { config, makeServer } from "../src/server.js";
import { investigate } from "../public/investigation.js";

const runs = Number(process.argv[2] ?? 20);
assert(Number.isInteger(runs) && runs >= 1 && runs <= 500, "Use 1–500 runs.");
const scenarios = [
  {
    name: "Checkout gateway deadline",
    service: "checkout-api",
    status: 504,
    stage: "upstream",
    source: "exact_mapping",
  },
  {
    name: "Search connection pool saturation",
    service: "search-api",
    status: 503,
    stage: "database",
    source: "configured_commit",
  },
  {
    name: "Order worker rejects a queue response",
    service: "order-sync",
    status: 502,
    stage: "queue",
    source: "unknown",
  },
];
const server = makeServer({
  ...config({}, true),
  clock: () => Date.parse("2026-12-09T12:00:00Z"),
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const base = "http://127.0.0.1:" + server.address().port + "/api/v1/incidents";
async function json(path) {
  const response = await fetch(base + path, {
    redirect: "error",
    signal: AbortSignal.timeout(3000),
  });
  assert.equal(response.status, 200);
  return response.json();
}
function percentile(values, fraction) {
  return Number(
    values
      .sort((a, b) => a - b)
      [Math.ceil(values.length * fraction) - 1].toFixed(2),
  );
}
try {
  const results = [];
  for (const scenario of scenarios) {
    const times = [];
    for (let run = 0; run <= runs; run++) {
      const start = performance.now();
      const { incidents } = await json(
        "?q=" + encodeURIComponent(scenario.service),
      );
      assert.equal(incidents.length, 1);
      const path = "/" + incidents[0].id;
      const detail = await json(path);
      const failure = detail.events[0];
      assert.equal(failure.status, scenario.status);
      assert(
        failure.spans.some(
          ({ stage, outcome }) =>
            stage === scenario.stage && outcome === "error",
        ),
      );
      const comparator = detail.context.find(({ ref }) => ref === "S1");
      assert.equal(comparator.status, 200);
      assert.equal(comparator.release, failure.release);
      const answer = investigate(
        detail.events,
        detail.context,
        "How did a successful request compare?",
      );
      assert(
        answer.observations.some(
          ({ refs }) => refs.includes("E1") && refs.includes("S1"),
        ),
      );
      const source = detail.sources.find(({ ref }) => ref === "E1");
      assert.equal(source.status, scenario.source);
      assert.equal(source.href, undefined);
      const bundle = await json(path + "/bundle");
      assert.deepEqual(bundle, detail.bundle);
      assert(!JSON.stringify(bundle).includes("vibe-fictional"));
      if (run > 0) times.push(performance.now() - start);
    }
    results.push({
      scenario: scenario.name,
      source: scenario.source,
      medianMs: percentile(times, 0.5),
      p95Ms: percentile(times, 0.95),
    });
  }
  console.log(
    JSON.stringify(
      {
        fixtureFailures: 80,
        concurrency: 1,
        runsPerScenario: runs,
        warmupPerScenario: 1,
        httpCallsPerRun: 3,
        results,
      },
      null,
      2,
    ),
  );
} finally {
  await new Promise((resolve) => server.close(resolve));
}
