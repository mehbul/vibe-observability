import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
  McpError,
  ErrorCode,
} from "@modelcontextprotocol/sdk/types.js";

const port = Number(process.env.VIBE_PORT ?? 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535)
  throw new Error("Invalid VIBE_PORT.");
const base = "http://127.0.0.1:" + port + "/api/v1/incidents";
const token = process.env.VIBE_READ_TOKEN;
const definitions = [
  {
    name: "list_incidents",
    description:
      "Find up to 25 recent failure groups in the configured local workspace. Optional substring matches title, service or route.",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string", maxLength: 80 } },
      additionalProperties: false,
    },
  },
  {
    name: "investigate_incident",
    description:
      "Read up to twelve events for one failure group, with observed facts, hypotheses and evidence references.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string", pattern: "^[a-f0-9]{24}$" } },
      required: ["id"],
      additionalProperties: false,
    },
  },
].map((t) => ({
  ...t,
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
}));
async function read(path) {
  const response = await fetch(base + path, {
    headers: token ? { Authorization: "Bearer " + token } : {},
    redirect: "error",
    signal: AbortSignal.timeout(3000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error("Workspace returned HTTP " + response.status + ".");
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > 262144)
      throw new Error("Workspace response exceeded its size limit.");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString());
}
function invalid() {
  throw new McpError(
    ErrorCode.InvalidParams,
    "Invalid tool name or arguments.",
  );
}
const server = new Server(
  { name: "vibe-observability", version: "0.1.0" },
  { capabilities: { tools: {} } },
);
server.setRequestHandler(ListToolsRequestSchema, () => ({
  tools: definitions,
}));
server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
  const args = params.arguments ?? {};
  let result;
  try {
    if (params.name === "list_incidents") {
      const q = args.query ?? "";
      if (
        Object.keys(args).some((k) => k !== "query") ||
        typeof q !== "string" ||
        q.length > 80
      )
        invalid();
      const index = await read("");
      const matches = index.incidents.filter((r) =>
        [r.title, r.service, r.route].some((v) =>
          v.toLowerCase().includes(q.toLowerCase()),
        ),
      );
      result = {
        demo: index.demo,
        incidents: matches.slice(0, 25),
        truncated: index.hasMore || matches.length > 25,
      };
    } else if (params.name === "investigate_incident") {
      if (
        Object.keys(args).length !== 1 ||
        typeof args.id !== "string" ||
        !/^[a-f0-9]{24}$/.test(args.id)
      )
        invalid();
      const { id, title, events, observations, hypotheses } = await read(
        "/" + args.id,
      );
      result = {
        id,
        title,
        analysis: "deterministic",
        events,
        observations,
        hypotheses,
      };
    } else invalid();
    return { content: [{ type: "text", text: JSON.stringify(result) }] };
  } catch (error) {
    if (error instanceof McpError) throw error;
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: "Cannot read the local workspace. Check its port, reader credential and incident ID.",
        },
      ],
    };
  }
});
await server.connect(new StdioServerTransport());
