import { createServer } from "node:http";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

export async function modelPeer(handle) {
  const calls = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    calls.push({
      path: req.url,
      method: req.method,
      headers: req.headers,
      data: JSON.parse(Buffer.concat(chunks)),
    });
    await handle(res, calls.length);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    calls,
    port: server.address().port,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

export function proposal(
  res,
  hypotheses = [
    {
      text: "The failed stage may account for the longer sampled request.",
      refs: ["E1"],
    },
  ],
) {
  res.setHeader("Content-Type", "application/json");
  res.end(
    JSON.stringify({
      done: true,
      done_reason: "stop",
      message: { role: "assistant", content: JSON.stringify({ hypotheses }) },
    }),
  );
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const peer = await modelPeer((res, count) =>
    count % 2 === 1
      ? proposal(res)
      : proposal(res, [{ text: "Invalid mock hypothesis.", refs: ["E999"] }]),
  );
  for (const signal of ["SIGINT", "SIGTERM"])
    process.once(signal, () => peer.close());
  console.log(`Mock inference: http://127.0.0.1:${peer.port}`);
}
