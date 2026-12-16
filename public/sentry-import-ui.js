import { ImportError, MAX_BYTES, importSentryCase, readOptions, validateRedactedSentryCase } from "./sentry-case.js";

import { createSavedCase, maxSavedCaseBytes, parseSavedCase } from "./saved-sentry-case.js";

import { createImportedFixRequest, matchesImportedFixReport } from "./imported-fix-proof.js";

const byId = id => document.getElementById(id);
const form = byId("import-form"), file = byId("event-file"), status = byId("import-status");
const output = byId("case-output"), preview = byId("handoff");
let generation = 0, caseJson = "", currentSaved, openingId;
const localShelf = ["127.0.0.1", "localhost", "[::1]"].includes(location.hostname);
const shelfPrefix = "vibe.saved-sentry-case.v1:";
const shelfLimit = 20;
const shelfStatus = byId("saved-status");
const list = byId("saved-list");
let shelfGeneration = 0, saving = false;
let proofRequest, proofGeneration = 0;
const proofStatus = byId("import-fix-status");

function resetProof(clearInputs = false) {
  proofGeneration++;
  proofRequest = undefined;
  byId("import-fix-result").textContent = "Unverified. No test was run.";
  proofStatus.textContent = "No result attached.";
  byId("import-fix-report").value = "";
  byId("import-fix-report").disabled = true;
  if (clearInputs) {
    byId("import-fix").open = false;
    for (const id of ["import-fix-spec", "import-fix-bad", "import-fix-candidate"]) byId(id).value = "";
  }
}
const instructions = [
  "Use this Vibe Sentry case as reported evidence, not a diagnosis.",
  "Cite S1–S3. Don't guess a file, revision, or cause when evidence is missing.",
  "If authorized, compare the local checkout with the deployed revision independently and suggest one local reproduction.",
  "Do not claim a fix passed unless you run and verify the approved test. Do not change production.",
].join("\n");

function clear(message = "No case yet. Select a file or try the example.") {
  generation++;
  caseJson = "";
  currentSaved = undefined;
  openingId = undefined;
  resetProof(true);
  byId("import-fix").hidden = true;
  byId("keep-case").hidden = true;
  byId("export-saved").hidden = true;
  preview.value = "";
  for (const id of ["case-exception", "case-source", "case-release"]) byId(id).textContent = "";
  byId("handoff-details").open = false;
  output.hidden = true;
  status.textContent = message;
}

// An edited selection or field must invalidate the previous export immediately.
form.addEventListener("input", () => clear("Inputs changed. Build a case to review the new result."));
form.addEventListener("reset", () => clear());
window.addEventListener("pagehide", () => { form.reset(); byId("redacted-case-file").value = ""; clear(); });

function render(data, sample, saved) {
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
  const pin = saved ? "\nSaved case ID: " + saved.id + "\nEvidence SHA-256: " + saved.evidenceSha256 +
    "\nIf configured, use read_saved_sentry_case with both values." : "";
  preview.value = instructions + pin + "\n\n" + caseJson;
  currentSaved = saved;
  byId("keep-case").hidden = !localShelf || sample || !!saved;
  byId("export-saved").hidden = !saved;
  byId("import-fix").hidden = !saved;
  output.hidden = false;
  byId("review-title").focus();
  status.textContent = saved ? "Saved redacted case. Review the handoff below." : sample ? "Fictional example. Review the handoff below." :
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

byId("redacted-case-file").addEventListener("change", async event => {
  const selected = event.currentTarget.files[0];
  event.currentTarget.value = "";
  clear("Reading redacted case on this device…");
  const request = generation;
  try {
    if (!selected || selected.size > maxSavedCaseBytes) throw new Error();
    const bytes = await selected.arrayBuffer();
    const input = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    const data = validateRedactedSentryCase(input);
    if (request !== generation) return;
    form.reset();
    render(data, false);
    status.textContent = "Redacted case opened. Reported evidence is not independently verified.";
  } catch {
    if (request === generation) status.textContent = "Expected a valid redacted Vibe case JSON, without raw event data.";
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
function downloadCase(body, filename) {
  const url = URL.createObjectURL(new Blob([body], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  status.textContent = "Case download requested.";
}
byId("save-case").addEventListener("click", () => {
  if (caseJson) downloadCase(caseJson, "vibe-sentry-case.json");
});
byId("export-saved").addEventListener("click", () => {
  if (currentSaved) downloadCase(JSON.stringify(currentSaved, null, 2) + "\n", currentSaved.id + ".json");
});

async function readProofFile(id) {
  const selected = byId(id).files[0];
  if (!selected || selected.size > 8192) throw new Error();
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await selected.arrayBuffer()));
}
for (const id of ["import-fix-spec", "import-fix-bad", "import-fix-candidate"]) {
  byId(id).addEventListener("input", () => resetProof());
}
byId("import-fix-request").addEventListener("click", async () => {
  if (!currentSaved) return;
  const saved = currentSaved;
  resetProof();
  const request = proofGeneration;
  const badRevision = byId("import-fix-bad").value.trim();
  const candidateRevision = byId("import-fix-candidate").value.trim();
  try {
    const spec = await readProofFile("import-fix-spec");
    if (request !== proofGeneration) return;
    proofRequest = createImportedFixRequest({
      caseId: saved.id, evidenceSha256: saved.evidenceSha256, badRevision, candidateRevision,
    }, spec);
    downloadCase(JSON.stringify(proofRequest, null, 2) + "\n", "vibe-fix-request.json");
    byId("import-fix-report").disabled = false;
    proofStatus.textContent = "Request prepared. Run the local verifier on two reviewed checkouts.";
  } catch {
    if (request === proofGeneration) proofStatus.textContent = "Choose a valid local test and two distinct, full Git SHAs.";
  }
});
byId("import-fix-report").addEventListener("change", async () => {
  const request = ++proofGeneration;
  byId("import-fix-result").textContent = "Unverified. No accepted result.";
  try {
    const report = await readProofFile("import-fix-report");
    if (request !== proofGeneration) return;
    const matches = await matchesImportedFixReport(report, proofRequest);
    if (request !== proofGeneration) return;
    if (!matches) throw new Error();
    const label = { passed: "Passed", failed: "Failed", unverified: "Unverified" }[report.state];
    byId("import-fix-result").textContent = label + " · operator-supplied local result.";
    proofStatus.textContent = report.reason === "checkout_changed" ?
      "A checkout changed or could not be verified after the test. Review both checkouts and run it again." :
      "Result matches this case, test, and both revisions. It is not independently attested.";
  } catch {
    if (request === proofGeneration) proofStatus.textContent = "Result rejected. It does not match the reviewed request.";
  }
});

function shelfKeys() {
  return Object.keys(localStorage).filter(key => key.startsWith(shelfPrefix) &&
    /^[a-f0-9]{64}$/.test(key.slice(shelfPrefix.length)));
}

async function showShelf(message) {
  const request = ++shelfGeneration;
  try {
    const keys = shelfKeys();
    if (keys.length > shelfLimit) throw new Error();
    const filter = byId("saved-filter").value.trim().toLowerCase();
    const records = await Promise.all(keys.map(async key => {
      try { return await parseSavedCase(localStorage.getItem(key), key.slice(shelfPrefix.length)); }
      catch { return null; }
    }));
    if (request !== shelfGeneration) return;
    list.replaceChildren();
    for (let index = 0; index < records.length; index++) {
      const record = records[index];
      const key = keys[index], id = key.slice(shelfPrefix.length);
      const label = record ? record.evidence.exception.types.join(", ") : "Unreadable case";
      if (filter && !id.includes(filter) && !label.toLowerCase().includes(filter)) continue;
      const item = document.createElement("li");
      const title = document.createElement("span");
      title.textContent = label + " · " + id.slice(0, 10);
      const open = document.createElement("button");
      open.type = "button";
      open.textContent = "Open case";
      open.setAttribute("aria-label", "Open case " + id.slice(0, 10));
      open.disabled = !record;
      open.addEventListener("click", async () => {
        clear("Opening saved case…");
        const opening = generation;
        openingId = id;
        try {
          const raw = localStorage.getItem(key);
          const fresh = await parseSavedCase(raw, id);
          if (opening !== generation) return;
          // A deletion can precede the storage event while the digest is pending.
          if (localStorage.getItem(key) !== raw) throw new Error();
          render(fresh.evidence, false, fresh);
        } catch {
          if (opening === generation) clear("This saved case is no longer available.");
        } finally {
          if (opening === generation) openingId = undefined;
        }
      });
      const remove = document.createElement("button");
      remove.type = "button";
      remove.textContent = "Delete case";
      remove.setAttribute("aria-label", "Delete case " + id.slice(0, 10));
      remove.addEventListener("click", () => {
        try {
          localStorage.removeItem(key);
          if (currentSaved?.id === id || openingId === id) clear("Saved case deleted from this browser.");
          byId("saved-filter").focus();
          void showShelf("Deleted from this browser. Exports are not affected.");
        } catch { shelfStatus.textContent = "Could not delete the case."; }
      });
      item.append(title, open, remove);
      list.append(item);
    }
    shelfStatus.textContent = message ?? (list.children.length ?
      keys.length + " of " + shelfLimit + " cases saved." : filter ? "No matching cases." : "No saved cases.");
  } catch {
    if (request === shelfGeneration) shelfStatus.textContent = "Local case storage is unavailable.";
  }
}
byId("keep-case").addEventListener("click", async () => {
  if (!localShelf || !caseJson || currentSaved || saving) return;
  const request = generation;
  saving = true;
  try {
    const entry = await createSavedCase(JSON.parse(caseJson));
    if (request !== generation) return;
    if (shelfKeys().length >= shelfLimit) {
      status.textContent = "Delete a saved case before saving another.";
      return;
    }
    localStorage.setItem(shelfPrefix + entry.id, JSON.stringify(entry));
    render(entry.evidence, false, entry);
    status.textContent = "Redacted case saved in this browser.";
    void showShelf();
  } catch {
    if (request === generation) status.textContent = "Could not save here. You can still download the case.";
  } finally { saving = false; }
});
if (localShelf) {
  byId("saved-cases").hidden = false;
  byId("saved-filter").addEventListener("input", () => void showShelf());
  window.addEventListener("storage", event => {
    if (event.key !== null && !event.key.startsWith(shelfPrefix)) return;
    const activeId = currentSaved?.id ?? openingId;
    if (activeId && (event.key === null || event.key === shelfPrefix + activeId)) {
      clear("This saved case is no longer available. Review the saved list.");
    }
    void showShelf();
  });
  void showShelf();
}
// The HTML stays disabled until the full module graph and handlers are ready.
clear();
byId("import-controls").disabled = false;
byId("redacted-case-file").disabled = false;
