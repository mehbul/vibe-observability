import assert from "node:assert/strict";
import test from "node:test";
import { pinEvidence } from "../src/evidence-pin.js";

test("evidence versions pin citation order but not object-key order or a sliding retention floor", () => {
  const key = "fictional-key-not-a-reader";
  const input = {
    id: "a".repeat(24),
    title: "Checkout timeout",
    events: [
      { status: 504, ref: "E1" },
      { status: 502, ref: "E2" },
    ],
    context: [],
    comparison: {
      window: { from: 1000, to: 5000 },
      healthy: { samples: [{ status: 200, ref: "S1" }] },
    },
    sources: [{ status: "unknown", ref: "E1" }],
  };
  const version = pinEvidence(input, key);
  const ordered = {
    ...input,
    events: [{ ref: "E1", status: 504 }, input.events[1]],
    comparison: {
      ...input.comparison,
      window: { to: 5000, from: 1100 },
    },
  };
  assert.equal(pinEvidence(ordered, key), version);
  assert.notEqual(
    pinEvidence({ ...input, events: [...input.events].reverse() }, key),
    version,
  );
  assert.notEqual(pinEvidence({ ...input, id: "b".repeat(24) }, key), version);
  assert.notEqual(pinEvidence(input, "other-fictional-reader"), version);
});
