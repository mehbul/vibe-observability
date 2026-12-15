import { constants, open } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { maxSavedCaseBytes, parseSavedCase, savedCaseIdPattern } from "../public/saved-sentry-case.js";

const idPattern = new RegExp(savedCaseIdPattern);
const valid = value => typeof value === "string" && value.length === 64 && idPattern.test(value);

export const savedSentryTool = {
  name: "read_saved_sentry_case",
  description: "Read a user-exported, redacted Sentry case from the configured local case folder. Ask for the case ID and evidence pin from the reviewed handoff. Imported evidence is reported, not independently verified; this tool never runs a fix.",
  inputSchema: {
    type: "object",
    properties: {
      id: { type: "string", pattern: savedCaseIdPattern },
      expectedEvidenceSha256: { type: "string", pattern: savedCaseIdPattern },
    },
    required: ["id", "expectedEvidenceSha256"],
    additionalProperties: false,
  },
};

export function validSavedCaseArgs(args) {
  return args && Object.keys(args).length === 2 && valid(args.id) && valid(args.expectedEvidenceSha256);
}

export async function readSavedSentryCase(folder, args) {
  if (!folder || !isAbsolute(folder) || !validSavedCaseArgs(args)) throw new Error();
  const fd = await open(join(folder, args.id + ".json"), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await fd.stat();
    if (!info.isFile() || info.size > maxSavedCaseBytes) throw new Error();
    const buffer = Buffer.alloc(maxSavedCaseBytes + 1);
    let length = 0;
    while (length < buffer.length) {
      const chunk = await fd.read(buffer, length, buffer.length - length, null);
      if (!chunk.bytesRead) break;
      length += chunk.bytesRead;
    }
    if (length > maxSavedCaseBytes) throw new Error();
    const entry = await parseSavedCase(new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, length)), args.id);
    if (entry.evidenceSha256 !== args.expectedEvidenceSha256) throw new Error();
    return entry;
  } finally {
    await fd.close();
  }
}
