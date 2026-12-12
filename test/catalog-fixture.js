import { capture } from "../src/sdk.js";

export function catalogFixture(now, count = 256) {
  const services = Array.from({ length: 16 }, (_, i) => "service-" + i);
  const routes = Array.from({ length: 16 }, (_, i) => "/path-" + i);
  routes[15] = "/legacy-checkout";
  const catalog = { services, routes, releases: ["v1"] };
  const inputs = Array.from({ length: count }, (_, i) => {
    const slot = i % 256;
    return {
      ...capture({
        service: services[Math.floor(slot / 16)],
        route: routes[slot % 16],
        method: "GET",
        kind: "timeout",
        release: "v1",
        status: 504,
        durationMs: 1000,
      }),
      occurredAt: new Date(now - (slot === 255 ? 60_000 : 0)).toISOString(),
    };
  });
  return { catalog, inputs };
}
