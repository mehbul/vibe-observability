import { requireInput } from "./model.js";

const minute = 60_000;
const grace = 90_000;
const iso = ts => new Date(ts).toISOString();

// Call once at the reviewed route boundary, before the handler runs. Start
// after the listener is ready; never pass sampled traffic through this hook.
export function startNodeRequestMeter(journal, replica, {
  clock = Date.now, monotonic = () => performance.now(), auto = true,
} = {}) {
  const { scope, from, until, replicas } = journal.meterConfig();
  requireInput(replicas.includes(replica), "Select a reviewed replica ID.");
  const wall = clock();
  const epoch = monotonic();
  let last = wall;
  let next = Math.max(from, (Math.floor(wall / minute) + 1) * minute);
  let closed = false, fault = null, skipped = 0, recorded = 0;
  const counts = new Map();
  const observed = new WeakSet();
  let timer;

  function stop(reason = null) {
    closed = true;
    fault = reason;
    clearInterval(timer);
    counts.clear();
  }

  function time() {
    const now = clock();
    if (now < last || Math.abs(now - wall - (monotonic() - epoch)) > 2000) {
      stop("clock_discontinuity");
      return null;
    }
    last = now;
    return now;
  }

  function observe(response) {
    if (closed || observed.has(response) || response.writableFinished) return;
    observed.add(response);
    response.once("finish", () => {
      if (closed) return;
      const now = time();
      if (now === null) return;
      const ts = Math.floor(now / minute) * minute;
      if (ts < next || ts >= until) return;
      let totals = counts.get(ts);
      if (!totals) counts.set(ts, totals = { totalRequests: 0, serverErrors: 0 });
      if (++totals.totalRequests > 1_000_000_000) {
        stop("count_limit");
        return;
      }
      if (response.statusCode >= 500 && response.statusCode < 600) totals.serverErrors++;
    });
  }

  function flush() {
    if (!closed) {
      const now = time();
      if (now !== null) {
        for (; next < until && next + minute <= now; next += minute) {
          if (next + minute + grace <= now) {
            skipped++;
          } else {
            try {
              journal.record({ ...scope, replica, minuteStart: iso(next), coverage: "complete",
                ...(counts.get(next) ?? { totalRequests: 0, serverErrors: 0 }) });
              recorded++;
            } catch {
              // Do not claim further coverage after a conflicting writer or
              // journal failure. Observability must not fail the HTTP response.
              stop("journal_rejected");
              break;
            }
          }
          counts.delete(next);
        }
        if (!closed && next >= until) stop();
      }
    }
    return { recorded, skipped, closed, fault };
  }
  if (auto) timer = setInterval(flush, 1000).unref();
  return { observe, flush, stop };
}
