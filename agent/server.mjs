import {
  investigate,
  validQuestion,
  questionLimit,
} from "../public/investigation.js";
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
      "Search all retained groups by title, service, route, method, kind or ID. Use the returned nextCursor as cursor with the same query to read the next page.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", maxLength: 80 },
        cursor: { type: "string", maxLength: 64 },
        limit: { type: "integer", minimum: 1, maximum: 25 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "investigate_incident",
    description:
      "Ask about timing, releases, correlated logs, successful requests or evidence coverage in one incident snapshot. Returns cited observations, hypotheses, evidence limits, bounded request cohorts and configured source connections when available.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", pattern: "^[a-f0-9]{24}$" },
        question: { type: "string", maxLength: questionLimit },
      },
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
      const limit = args.limit ?? 25;
      if (
        Object.keys(args).some(
          (k) => !["query", "limit", "cursor"].includes(k),
        ) ||
        typeof q !== "string" ||
        q.length > 80 ||
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > 25 ||
        (args.cursor !== undefined &&
          (typeof args.cursor !== "string" || args.cursor.length > 64))
      )
        invalid();
      const params = new URLSearchParams({ q, limit: String(limit) });
      if (args.cursor !== undefined) params.set("cursor", args.cursor);
      const index = await read("?" + params);
      result = {
        demo: index.demo,
        incidents: index.incidents,
        truncated: index.hasMore,
        nextCursor: index.nextCursor,
      };
    } else if (params.name === "investigate_incident") {
      if (
        Object.keys(args).some((k) => k !== "id" && k !== "question") ||
        !validQuestion(args.question === undefined ? "" : args.question) ||
        typeof args.id !== "string" ||
        !/^[a-f0-9]{24}$/.test(args.id)
      )
        invalid();
      const {
        id,
        title,
        events,
        context = [],
        comparison,
        sources,
      } = await read("/" + args.id);
      result = {
        id,
        title,
        analysis: "deterministic",
        events,
        context,
        ...(comparison ? { comparison } : {}),
        ...(sources === undefined ? {} : { sources }),
        ...investigate(events, context, args.question),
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
