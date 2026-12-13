// A projection of the authenticated E1 waterfall, never inferred from timing,
// matching service names, or unobserved parent identifiers.
export function observedDependencies(data) {
  if (!data || data.spansCapped) return [];
  const spans = new Map(data.spans.map((s) => [s.ref, s]));
  const edges = new Map();
  for (const child of data.spans) {
    if (child.relation !== "observed") continue;
    const parent = spans.get(child.parent);
    if (!parent || parent.service === child.service) continue;
    const key = JSON.stringify([parent.service, child.service]);
    if (!edges.has(key))
      edges.set(key, { from: parent.service, to: child.service, links: [] });
    edges.get(key).links.push({ parent: parent.ref, child: child.ref });
  }
  return [...edges.values()];
}

// Relative text timings carry the same information as the decorative bars.
export function waterfallCard(data) {
  const el = (tag, text, cls) => {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  };
  const section = el("section", undefined, "waterfall comparison");
  section.setAttribute("aria-label", "Distributed trace waterfall");
  section.append(el("h3", "Trace waterfall"));
  if (!data) {
    section.append(
      el(
        "p",
        "No timed spans received for this trace. Durations alone cannot show call order.",
        "comparison-note",
      ),
    );
    return section;
  }
  const ms = (us) => Number((us / 1000).toFixed(3)) + " ms";
  section.append(
    el(
      "p",
      data.spans.length +
        " timed spans · " +
        new Set(data.spans.map((s) => s.service)).size +
        " services · " +
        ms(data.totalUs) +
        " observed window",
    ),
  );
  const dependencies = el("section", undefined, "trace-dependencies");
  dependencies.setAttribute("aria-label", "Observed service dependencies");
  dependencies.append(el("h4", "Service dependencies"));
  const edges = observedDependencies(data);
  dependencies.append(
    el("p", "This trace only. Each direction comes from a received parent and child span; this is not a complete map of your system.", "comparison-note"),
  );
  const summaries = new Map();
  if (edges.length) {
    const edgeList = el("ul");
    for (const edge of edges) {
      const item = el("li");
      item.append(
        el("strong", edge.from + " → " + edge.to),
        el("small", edge.links.length + (edge.links.length === 1 ? " observed link" : " observed links")),
      );
      const evidence = el("div", undefined, "dependency-links");
      for (const link of edge.links) {
        const button = el("button", link.parent + " → " + link.child);
        button.type = "button";
        button.setAttribute("aria-label", "Inspect span " + link.child + " in the waterfall (child of " + link.parent + ")");
        button.addEventListener("click", () => {
          const summary = summaries.get(link.child);
          if (summary) {
            summary.parentElement.open = true;
            summary.focus();
          }
        });
        evidence.append(button);
      }
      item.append(evidence);
      edgeList.append(item);
    }
    dependencies.append(edgeList);
  } else {
    dependencies.append(el("p", data.spansCapped
      ? "Dependency links withheld because the trace was capped."
      : "No cross-service parent-child links verified in the received spans."));
  }
  section.append(dependencies);
  const list = el("ol", undefined, "waterfall-rows");
  const relations = {
    root: "No parent reported",
    not_received: "Parent not received",
    ambiguous: "Ambiguous parent",
    cycle: "Cyclic parent omitted",
    clipped: "Parent unavailable in capped trace",
  };
  const line = (l) =>
    l.severity +
    " · " +
    l.stage +
    " · " +
    l.code +
    " · " +
    l.service +
    " · " +
    new Date(l.occurred).toISOString();
  const ns = "http://www.w3.org/2000/svg";
  for (const s of data.spans) {
    const row = el("li");
    const details = el("details"),
      summary = el("summary");
    summaries.set(s.ref, summary);
    const tag = el("span", s.ref, "waterfall-ref");
    const label =
      s.service +
      " · " +
      s.role +
      (s.route
        ? " · " + s.method + " " + s.route
        : s.stage
          ? " · " + s.stage
          : "");
    summary.append(tag, el("b", label));
    const track = document.createElementNS(ns, "svg");
    track.setAttribute("viewBox", "0 0 100 4");
    track.setAttribute("preserveAspectRatio", "none");
    track.setAttribute("aria-hidden", "true");
    track.setAttribute("focusable", "false");
    track.classList.add("waterfall-track");
    const bar = document.createElementNS(ns, "rect");
    const x = data.totalUs
      ? Math.min(99.5, (100 * s.offsetUs) / data.totalUs)
      : 0;
    bar.setAttribute("x", x);
    bar.setAttribute("y", 0);
    bar.setAttribute(
      "width",
      Math.min(
        100 - x,
        Math.max(0.5, data.totalUs ? (100 * s.durationUs) / data.totalUs : 0),
      ),
    );
    bar.setAttribute("height", 4);
    track.append(bar);
    const parent = s.parent ? "Child of " + s.parent : relations[s.relation];
    summary.append(
      el(
        "small",
        "+" + ms(s.offsetUs) + " · " + ms(s.durationUs) + " · " + parent,
      ),
      track,
    );
    details.append(
      summary,
      el(
        "p",
        s.release + (s.status ? " · HTTP " + s.status : "") + " · " + parent,
      ),
    );
    const logs = data.logs.filter((l) => l.span === s.ref);
    const content = el("ul");
    for (const l of logs) content.append(el("li", line(l)));
    details.append(
      logs.length ? content : el("p", "No matching span logs received."),
    );
    row.append(details);
    list.append(row);
  }
  section.append(list);
  const unbound = data.logs.filter((l) => !l.span);
  if (unbound.length) {
    const d = el("details"),
      ul = el("ul");
    d.append(
      el(
        "summary",
        unbound.length + " trace-level logs without an unambiguous span match",
      ),
    );
    for (const l of unbound) ul.append(el("li", line(l)));
    d.append(ul);
    section.append(d);
  }
  section.append(
    el(
      "p",
      [
        "Received spans and coded logs within 10 minutes of E1 on either side. Missing instrumentation and clock skew can affect the view.",
        data.spansCapped ? "Span list capped; parent links withheld." : "",
        data.logsCapped ? "Log list capped." : "",
      ]
        .filter(Boolean)
        .join(" "),
      "comparison-note",
    ),
  );
  return section;
}
