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
export function credentials(read, write) {
  if (
    ![read, write].every(
      (s) => typeof s === "string" && /^[!-~]{32,256}$/.test(s),
    ) ||
    equal(read, write)
  )
    throw new Error(
      "Set distinct VIBE_READ_TOKEN and VIBE_INGEST_TOKEN values of 32–256 printable characters.",
    );
}
export function reader(header, read) {
  return (
    equal(header, "Bearer " + read) ||
    equal(header, "Basic " + btoa("viewer:" + read))
  );
}
export function writer(header, write) {
  requireInput(
    equal(header, "Bearer " + write),
    "Ingest credential required.",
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
