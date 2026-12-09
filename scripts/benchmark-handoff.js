import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { seed } from "../src/demo.js";
import { config, makeServer } from "../src/server.js";
import { Store } from "../src/store.js";

const clock = () => Date.parse("2026-12-09T12:00:00Z");
const options = { ...config({}, true), clock };
const directory = mkdtempSync(join(tmpdir(), "vibe-handoff-"));
const git = (...args) =>
  execFileSync("git", ["-C", directory, ...args], { encoding: "utf8" }).trim();
const store = new Store(":memory:", options);
const server = makeServer(options);

try {
  seed(store);
  const logs = join(directory, "requests.jsonl");
  const columns = "id,service,release,method,route,status,duration,occurred";
  const records = store.db
    .prepare(
      `SELECT ${columns},kind FROM events
     UNION ALL SELECT ${columns},NULL AS kind FROM signals WHERE type='success'`,
    )
    .all();
  writeFileSync(logs, records.map((row) => JSON.stringify(row)).join("\n"));
  git("init", "--quiet");
  writeFileSync(
    join(directory, "gateway-client.ts"),
    "export const deadlineMs = 2400;\n",
  );
  git("add", "gateway-client.ts");
  git(
    "-c",
    "user.name=Fictional Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "-c",
    "commit.gpgSign=false",
    "commit",
    "--quiet",
    "-m",
    "Fictional release source",
  );
  const commit = git("rev-parse", "HEAD");
  const release = {
    checkout: {
      repository: "vibe-fictional/shop-checkout",
      commit,
      path: "gateway-client.ts",
      line: 1,
    },
    search: { repository: "vibe-fictional/shop-search", commit },
  };
  const manifest = join(directory, "release.json");
  writeFileSync(manifest, JSON.stringify(release));

  // Use resolvable synthetic commits for the comparison without browser network.
  for (const [key, entry] of options.sourceMap.mapped) {
    entry.commit = commit;
    if (key.includes("checkout-api"))
      for (const location of entry.spans.values())
        Object.assign(location, { path: release.checkout.path, line: 1 });
  }
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}/api/v1/incidents`;
  const get = async (path) => {
    const response = await fetch(base + path, {
      signal: AbortSignal.timeout(3000),
    });
    assert(response.ok);
    return response.json();
  };
  const median = (samples) => {
    const sorted = samples
      .map(({ duration }) => duration)
      .sort((a, b) => a - b);
    return (
      (sorted[Math.floor((sorted.length - 1) / 2)] +
        sorted[Math.floor(sorted.length / 2)]) /
      2
    );
  };
  const sorted = (list) =>
    list.sort((a, b) => b.occurred - a.occurred || a.id.localeCompare(b.id));
  for (const [scenario, service] of [
    ["checkout", "checkout-api"],
    ["search", "search-api"],
    ["orders", "order-sync"],
  ]) {
    const { incidents } = await get("?q=" + service);
    const detail = await get("/" + incidents[0].id);
    const comparison = detail.comparison;
    const source = detail.sources.find(({ ref }) => ref === "E1");

    // Manual baseline. Search logs, anchor the failure, partition and sort the
    // cohorts, compute medians, resolve the release manifest, verify the
    // immutable source target, then assemble the handoff values.
    const rows = readFileSync(logs, "utf8")
      .split("\n")
      .map((line) => JSON.parse(line));
    const anchor = sorted(
      rows.filter((row) => row.service === service && row.kind),
    )[0];
    const relevant = rows.filter(
      (row) =>
        ["service", "release", "method", "route"].every(
          (key) => row[key] === anchor[key],
        ) &&
        row.occurred >= anchor.occurred - 3600000 &&
        row.occurred <= anchor.occurred,
    );
    const failed = sorted(relevant.filter((row) => row.kind === anchor.kind));
    const healthy = sorted(relevant.filter((row) => !row.kind));
    const heads = [failed.slice(0, 8), healthy.slice(0, 8)];
    const medians = heads.every((side) => side.length >= 3)
      ? heads.map(median)
      : null;
    const target = JSON.parse(readFileSync(manifest, "utf8"))[scenario];
    if (target?.path)
      assert.match(
        git("show", `${target.commit}:${target.path}`),
        /deadlineMs/,
      );
    else if (target)
      assert.equal(git("cat-file", "-t", target.commit), "commit");
    assert.deepEqual(comparison.window, {
      from: anchor.occurred - 3600000,
      to: anchor.occurred,
    });
    for (const [group, expected] of [
      [comparison.failed, failed],
      [comparison.healthy, healthy],
    ]) {
      assert.deepEqual(
        group.samples.map(({ occurred, status, duration }) => [
          occurred,
          status,
          duration,
        ]),
        expected
          .slice(0, 8)
          .map(({ occurred, status, duration }) => [
            occurred,
            status,
            duration,
          ]),
      );
      assert.equal(group.moreAvailable, expected.length > 8);
    }
    assert.deepEqual(
      comparison.medianMs ? Object.values(comparison.medianMs) : null,
      medians,
    );
    assert.equal(
      source.status,
      target?.path ? "exact_mapping" : target ? "configured_commit" : "unknown",
    );
    assert.equal(source.commit, target?.commit);
    assert.equal(source.location?.path, target?.path);
    assert.equal(source.location?.line, target?.line);
    console.log(
      `${scenario}: equivalent cohort and source handoff; ${source.status}; ${comparison.state}`,
    );
  }
} finally {
  if (server.listening) await new Promise((resolve) => server.close(resolve));
  store.db.close();
  rmSync(directory, { recursive: true, force: true });
}
