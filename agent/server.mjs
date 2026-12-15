import { readSavedSentryCase, savedSentryTool, validSavedCaseArgs } from "./saved-sentry-case.mjs";
import { getIncidentPrompt, incidentPrompts } from "./incident-prompts.mjs";
import {
  investigate,
  validQuestion,
  questionLimit,
} from "../public/investigation.js";
import { validEvidenceVersion } from "../src/evidence-pin.js";
import { projectSourceDiagnosis, sourceDiagnosisSchema } from "./source-diagnosis.mjs";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
  GetPromptRequestSchema,
  ListPromptsRequestSchema,
  McpError,
  ErrorCode,
} from "@modelcontextprotocol/sdk/types.js";

const port = Number(process.env.VIBE_PORT ?? 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535)
  throw new Error("Invalid VIBE_PORT.");
const environment = process.env.VIBE_ENVIRONMENT ?? "production";
if (!["production", "staging"].includes(environment))
  throw new Error("VIBE_ENVIRONMENT must be production or staging.");
const base = "http://127.0.0.1:" + port +
  (environment === "staging" ? "/env/staging" : "") + "/api/v1/incidents";
const token = process.env.VIBE_READ_TOKEN;
const caseFolder = process.env.VIBE_SAVED_CASE_DIR;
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
      "Investigate an incident with cited evidence, request cohorts and configured source connections. When available, sourceDiagnosis advises on the source link for E1. When using an agent brief, pass its expectedEvidenceVersion; if that evidence changed or is unavailable, ask for a refreshed brief rather than retrying without it.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", pattern: "^[a-f0-9]{24}$" },
        question: { type: "string", maxLength: questionLimit },
        expectedEvidenceVersion: {
          type: "string",
          pattern: "^[a-f0-9]{64}$",
        },
      },
      required: ["id"],
      additionalProperties: false,
    },
  },
  ...(caseFolder ? [savedSentryTool] : []),
].map((t) => ({
  ...t,
  outputSchema: {
    type: "object",
    required: ["nextStep"],
    properties: {
      ...(t.name === "investigate_incident" ? { sourceDiagnosis: sourceDiagnosisSchema } : {}),
      nextStep: {
        type: "string",
        enum: t.name === "list_incidents"
          ? ["select_incident", "continue_search", "refine_search"]
          : t.name === savedSentryTool.name
            ? ["review_reported_evidence", "check_case_export"]
            : ["review_evidence", "refresh_brief"],
      },
    },
  },
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
}));
class WorkspaceReadError extends Error {
  constructor(status) {
    super("Workspace returned HTTP " + status + ".");
    this.status = status;
  }
}
// JSON text keeps older clients working; current clients can read structuredContent.
const toolResult = (result, isError = false) => ({
  ...(isError ? { isError } : {}),
  structuredContent: result,
  content: [{ type: "text", text: JSON.stringify(result) }],
});

const evidenceError = (state) => toolResult({
  state,
  nextStep: "refresh_brief",
  message:
    "The brief's evidence changed or is unavailable. Ask for a refreshed brief. Do not retry without the pin.",
}, true);

async function read(path, expected) {
  const response = await fetch(base + path, {
    headers: {
      ...(token ? { Authorization: "Bearer " + token } : {}),
      ...(expected ? { "Vibe-Evidence-Version": expected } : {}),
    },
    redirect: "error",
    signal: AbortSignal.timeout(3000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new WorkspaceReadError(response.status);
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
  { capabilities: { tools: {}, prompts: {} } },
);
server.setRequestHandler(ListPromptsRequestSchema, () => ({ prompts: incidentPrompts }));
server.setRequestHandler(GetPromptRequestSchema, ({ params }) => getIncidentPrompt(params.name, params.arguments));

server.setRequestHandler(ListToolsRequestSchema, () => ({
  tools: definitions,
}));
server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
  const args = params.arguments ?? {};
  let result;
  try {
    if (caseFolder && params.name === savedSentryTool.name) {
      if (!validSavedCaseArgs(args)) invalid();
      try {
        const entry = await readSavedSentryCase(caseFolder, args);
        return toolResult({ ...entry, fixVerification: "not_run", nextStep: "review_reported_evidence" });
      } catch {
        return toolResult({
          nextStep: "check_case_export",
          message: "The requested redacted case is missing, invalid, or does not match the reviewed evidence pin. Do not retry with a different pin.",
        }, true);
      }
    } else if (params.name === "list_incidents") {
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
        ...(index.environment ? { environment: index.environment } : {}),
        incidents: index.incidents,
        truncated: index.hasMore,
        nextCursor: index.nextCursor,
        nextStep: index.incidents.length
          ? "select_incident"
          : index.nextCursor ? "continue_search" : "refine_search",
      };
    } else if (params.name === "investigate_incident") {
      const expected = args.expectedEvidenceVersion;
      if (
        Object.keys(args).some(
          (k) => !["id", "question", "expectedEvidenceVersion"].includes(k),
        ) ||
        (expected !== undefined && !validEvidenceVersion(expected)) ||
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
        releaseBaseline,
        environment: scope,
        releaseTraffic,
        waterfall,
        sources,
        sourceDiagnosis: diagnosis,
        evidenceVersion,
      } = await read("/" + args.id, expected);
      // Older server versions ignore the header. Never use their unpinned result
      // when an agent explicitly asks for evidence from a brief.
      if (expected && evidenceVersion !== expected)
        return evidenceError("evidence_unavailable");
      const sourceDiagnosis = projectSourceDiagnosis(diagnosis);
      result = {
        id,
        title,
        ...(validEvidenceVersion(evidenceVersion) ? { evidenceVersion } : {}),
        ...(scope ? { environment: scope } : {}),
        analysis: "deterministic",
        nextStep: "review_evidence",
        evidenceSelection: expected ? "matched_brief" : "latest",
        fixVerification: "not_run",
        events,
        context,
        ...(comparison ? { comparison } : {}),
        ...(releaseBaseline ? { releaseBaseline } : {}),
        ...(releaseTraffic ? { releaseTraffic } : {}),
        ...(waterfall ? { waterfall } : {}),
        ...(sources === undefined ? {} : { sources }),
        ...(sourceDiagnosis ? { sourceDiagnosis } : {}),
        ...investigate(events, context, args.question),
      };
    } else invalid();
    return toolResult(result);
  } catch (error) {
    if (error instanceof McpError) throw error;
    if (args.expectedEvidenceVersion && error instanceof WorkspaceReadError) {
      if (error.status === 409) return evidenceError("evidence_changed");
      if (error.status === 404) return evidenceError("evidence_unavailable");
    }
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
