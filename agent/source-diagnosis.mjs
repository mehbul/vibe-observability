// Source diagnostics are a fixed, advisory contract, not raw upstream text.
const nextSteps = new Map([
  ["source_linked", "review_reported_line"],
  ["mapping_not_configured", "check_source_configuration"],
  ["build_not_registered", "register_observed_release"],
  ["frame_unavailable", "check_frame_capture"],
  ["source_unavailable", "review_source_setup"],
]);

export const sourceDiagnosisSchema = {
  type: "object",
  description: "Read-only source-link diagnosis for the latest request (E1).",
  required: ["code", "nextStep"],
  additionalProperties: false,
  properties: {
    code: { type: "string" },
    nextStep: { type: "string" },
  },
  oneOf: [...nextSteps].map(([code, nextStep]) => ({
    properties: { code: { const: code }, nextStep: { const: nextStep } },
  })),
};

export function projectSourceDiagnosis(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const { code, nextStep } = value;
  if (typeof code !== "string" || !nextSteps.has(code) || nextSteps.get(code) !== nextStep)
    return undefined;
  return { code, nextStep };
}
