import { ImportError, MAX_BYTES, importSentryCase, readOptions } from "./sentry-case.js";

const byId = id => document.getElementById(id);
const form = byId("import-form"), file = byId("event-file"), status = byId("import-status");
const output = byId("case-output"), preview = byId("handoff");
let generation = 0, caseJson = "";
const instructions = [
  "Use this Vibe Sentry case as reported evidence, not a diagnosis.",
  "Cite S1–S3. Don't guess a file, revision, or cause when evidence is missing.",
  "If authorized, compare the local checkout with the deployed revision independently and suggest one local reproduction.",
  "Do not claim a fix passed unless you run and verify the approved test. Do not change production.",
].join("\n");

function clear(message = "No case yet. Select a file or try the example.") {
  generation++;
  caseJson = "";
  preview.value = "";
  for (const id of ["case-exception", "case-source", "case-release"]) byId(id).textContent = "";
  byId("handoff-details").open = false;
  output.hidden = true;
  status.textContent = message;
}

// An edited selection or field must invalidate the previous export immediately.
form.addEventListener("input", () => clear("Inputs changed. Build a case to review the new result."));
form.addEventListener("reset", () => clear());
window.addEventListener("pagehide", () => { form.reset(); clear(); });

function render(data, sample) {
  const { exception, source, release } = data;
  byId("case-exception").textContent = exception.types.join(", ") + " · " +
    exception.count + (exception.count === 1 ? " exception" : " exceptions");
  byId("case-source").textContent = ({
    reported_unverified: () => source.file + ":" + source.line + " · reported, not verified",
    no_in_app_frame: () => "No in-app frame was reported.",
    missing_reviewed_location: () => "Location withheld. No usable match was found in the approved paths.",
    multiple_reported_locations: () => "Location withheld. The event reports conflicting frames.",
  })[source.status]();
  byId("case-release").textContent = ({
    matches_reviewed_revision_label: "Label matches the reviewed SHA. Deployment is not verified.",
    does_not_match_reviewed_revision: "Label does not match the reviewed SHA.",
    reported_not_compared: "Label was reported but not compared.",
    not_reported: "No release label was reported.",
  })[release.status];
  caseJson = JSON.stringify(data, null, 2) + "\n";
  preview.value = instructions + "\n\n" + caseJson;
  output.hidden = false;
  byId("review-title").focus();
  status.textContent = sample ? "Fictional example. Review the handoff below." :
    "Case ready to review. The original event stays on this device.";
}

form.addEventListener("submit", async event => {
  event.preventDefault();
  clear("Reading the file on this device…");
  const selected = file.files[0], request = generation;
  if (!selected) {
    status.textContent = "Choose one Sentry event JSON file first.";
    file.focus();
    return;
  }
  try {
    if (selected.size > MAX_BYTES) throw new ImportError("size");
    const sources = byId("source-paths").value.split("\n").map(s => s.trim()).filter(Boolean);
    const definition = readOptions({ sources, prefix: byId("filename-prefix").value || undefined,
      revision: byId("reviewed-revision").value.trim() || undefined });
    const bytes = await selected.arrayBuffer();
    if (request === generation) render(importSentryCase(bytes, definition), false);
  } catch (error) {
    if (request !== generation) return;
    status.textContent = error instanceof ImportError ? error.message : "The file could not be read. Select it again.";
  }
});

byId("load-example").addEventListener("click", () => {
  form.reset();
  const source = "src/checkout.js";
  const event = { event_id: "00000000000000000000000000000001", type: "error",
    exception: { values: [{ type: "TypeError", stacktrace: { frames: [{ filename: source, lineno: 34, in_app: true }] } }] } };
  render(importSentryCase(new TextEncoder().encode(JSON.stringify(event)), readOptions({ sources: [source] })), true);
});

byId("copy-handoff").addEventListener("click", async () => {
  if (!caseJson) return;
  const request = generation;
  try {
    await navigator.clipboard.writeText(preview.value);
    if (request === generation) status.textContent = "Agent handoff copied.";
  } catch {
    if (request !== generation) return;
    byId("handoff-details").open = true;
    preview.focus();
    preview.select();
    status.textContent = "Clipboard unavailable. Copy the selected handoff text.";
  }
});
byId("save-case").addEventListener("click", () => {
  if (!caseJson) return;
  const url = URL.createObjectURL(new Blob([caseJson], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "vibe-sentry-case.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  status.textContent = "Case download requested.";
});

// The HTML stays disabled until the full module graph and handlers are ready.
clear();
byId("import-controls").disabled = false;
