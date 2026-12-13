import { timingSafeEqual, createHash } from "node:crypto";
import { requireInput } from "./model.js";
export const securityHeaders = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy":
    "default-src 'self'; style-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
};
export const challenge = 'Basic realm="Vibe workspace", charset="UTF-8"';
const equal = (a, b) =>
  timingSafeEqual(
    ...[a, b].map((s) => createHash("sha256").update(s).digest()),
  );
export function credentials(read, write, operatorToken) {
  if (
    ![read, write].every(
      (s) => typeof s === "string" && /^[!-~]{32,256}$/.test(s),
    ) ||
    equal(read, write)
  )
    throw new Error(
      "Set distinct VIBE_READ_TOKEN and VIBE_INGEST_TOKEN values of 32–256 printable characters.",
    );
  if (
    operatorToken !== undefined &&
    (typeof operatorToken !== "string" ||
      !/^[!-~]{32,256}$/.test(operatorToken) ||
      equal(read, operatorToken) ||
      equal(write, operatorToken))
  )
    throw new Error(
      "Set a distinct VIBE_OPERATOR_TOKEN of 32–256 printable characters, or unset it to disable status changes.",
    );
}
export function operatorAccess(
  header,
  operatorToken,
  intent,
  origin,
  host,
  site,
) {
  requireInput(
    Boolean(operatorToken),
    "Operator changes are disabled.",
    403,
  );
  requireInput(
    equal(header, "Bearer " + operatorToken),
    "Operator credential required.",
    401,
  );
  requireInput(
    intent === "1" &&
      (!site || site === "same-origin" || site === "none") &&
      (!origin || origin === "http://" + host || origin === "https://" + host),
    "Explicit same-origin operator request required.",
    403,
  );
}
export function reader(header, read) {
  return (
    equal(header, "Bearer " + read) ||
    equal(header, "Basic " + btoa("viewer:" + read))
  );
}
export function writer(header, write, role = "Ingest") {
  requireInput(
    equal(header, "Bearer " + write),
    role + " credential required.",
    401,
  );
}
export function mediaType(type, encoding) {
  requireInput(
    type?.split(";")[0].trim() === "application/json",
    "Send application/json.",
    415,
  );
  requireInput(!encoding, "Compressed intake is unsupported.", 415);
}
