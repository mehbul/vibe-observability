import assert from "node:assert/strict";
import test from "node:test";
import { observedDependencies } from "../public/waterfall-view.js";

test("groups only observed cross-service edges with directional span evidence", () => {
  const spans = [
    { ref: "W1", service: "checkout", relation: "root" },
    { ref: "W2", service: "checkout", relation: "observed", parent: "W1" },
    { ref: "W3", service: "billing", relation: "observed", parent: "W2" },
    { ref: "W4", service: "billing", relation: "observed", parent: "W1" },
    { ref: "W5", service: "shipping", relation: "ambiguous", parent: "W1" },
    { ref: "W6", service: "inventory", relation: "not_received" },
    { ref: "W7", service: "checkout", relation: "observed", parent: "W4" },
    { ref: "W8", service: "inventory", relation: "observed", parent: "W0" },
    { ref: "W9", service: "shipping", relation: "cycle" },
  ];
  assert.deepEqual(observedDependencies({ spans }), [
    { from: "checkout", to: "billing", links: [
      { parent: "W2", child: "W3" }, { parent: "W1", child: "W4" },
    ] },
    { from: "billing", to: "checkout", links: [{ parent: "W4", child: "W7" }] },
  ]);
  assert.deepEqual(observedDependencies({ spans, spansCapped: true }), []);
  assert.deepEqual(observedDependencies(null), []);
});
