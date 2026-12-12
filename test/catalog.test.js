import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { catalogFixture } from "./catalog-fixture.js";
import { makeServer } from "../src/server.js";
import { Store } from "../src/store.js";
import { send } from "../src/sdk.js";
import { day } from "../src/model.js";

test("private HTTP inbox searches beyond 200 groups and pages through timestamp ties", async (t) => {
  const read = randomBytes(32).toString("hex");
  const write = randomBytes(32).toString("hex");
  const { catalog, inputs } = catalogFixture(Date.now());
  const server = makeServer({ read, write, catalog, path: ":memory:" });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = "http://127.0.0.1:" + server.address().port;
  const ids = [];
  for (const input of inputs)
    ids.push((await send(base, write, input)).incident);
  const get = (params) =>
    fetch(base + "/api/v1/incidents?" + new URLSearchParams(params), {
      headers: { Authorization: "Bearer " + read },
    });
  const found = await (await get({ q: "legacy-checkout" })).json();
  assert.equal(found.incidents.length, 16);
  assert(found.incidents.some(({ id }) => id === ids.at(-1)));
  const pages = [];
  let cursor;
  do {
    const data = await (
      await get(cursor ? { cursor, limit: "31" } : { limit: "31" })
    ).json();
    pages.push(...data.incidents.map(({ id }) => id));
    cursor = data.nextCursor;
  } while (cursor && pages.length <= 256);
  assert.equal(pages.length, 256);
  assert.deepEqual(new Set(pages), new Set(ids));
  assert.equal(pages.at(-1), ids.at(-1));
  const top = await (await get({ limit: "1" })).json();
  assert.equal(
    (await get({ q: "legacy", cursor: top.nextCursor })).status,
    400,
  );
  assert.equal((await get({ limit: "101" })).status, 400);
  assert.equal(
    top.hourly.reduce((a, b) => a + b),
    256,
  );
});

test("catalog tracks retention within an incident before and after the sweep", () => {
  let now = Date.now();
  const {
    catalog,
    inputs: [input],
  } = catalogFixture(now, 1);
  const s = new Store(":memory:", { catalog, days: 1, clock: () => now });
  try {
    const old = {
      ...input,
      occurredAt: new Date(now - day + 1000).toISOString(),
      eventId: "00000000-0000-4000-8000-000000000001",
    };
    s.ingest(old);
    s.ingest(input);
    assert.equal(s.overview().incidents[0].count, 2);
    now += 2000;
    const row = s.overview().incidents[0];
    assert.equal(row.count, 1);
    assert.equal(row.firstSeen, Date.parse(input.occurredAt));
    s.prune();
    assert.deepEqual(s.overview().incidents[0], row);
  } finally {
    s.db.close();
  }
});
