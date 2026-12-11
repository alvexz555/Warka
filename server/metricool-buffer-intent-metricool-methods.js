import { fail } from "./metricool-buffer-intent-errors.js";
import { validReference } from "./metricool-buffer-intent-validation.js";

export function createMetricoolMethods({ withIntent, withVerifiedIntent, record, now, verifyProviderOutcome }) {
  return {
    async recordMetricoolOutcome({ intentId, outcome, evidenceRef } = {}) {
      if (outcome === "timeout" || outcome === "network_error" || outcome === "ambiguous") {
        return withIntent(intentId, intent => {
          if (intent.state !== "metricool_pending") fail("invalid_transition", "Resultado Metricool já registrado ou intenção não está aguardando.");
          intent.state = "reconciliation_required";
          const at = now();
          intent.pause = { provider: "metricool", outcome, at };
          record(intent, "metricool_ambiguous", { outcome }, at);
        });
      }
      if (outcome !== "published" && outcome !== "rejected_before_send") {
        fail("invalid_outcome", "Resultado Metricool não reconhecido; trate-o como ambíguo.");
      }
      if (outcome === "rejected_before_send" && !validReference(evidenceRef)) {
        fail("evidence_required", "A referência da rejeição anterior ao envio é obrigatória.");
      }
      const resolution = outcome === "published" ? "metricool_published" : "metricool_rejected_before_send";
      const normalizedEvidence = outcome === "rejected_before_send" ? evidenceRef.trim() : null;
      return withVerifiedIntent(intentId, {
        provider: "metricool", resolution, verifier: verifyProviderOutcome
      }, intent => {
        if (intent.state !== "metricool_pending") fail("invalid_transition", "Resultado Metricool já registrado ou intenção não está aguardando.");
        return current => {
          current.state = resolution;
          if (normalizedEvidence) current.metricoolEvidenceRef = normalizedEvidence;
          record(current, resolution, normalizedEvidence ? { evidenceRef: normalizedEvidence } : {});
        };
      });
    },
  };
}
