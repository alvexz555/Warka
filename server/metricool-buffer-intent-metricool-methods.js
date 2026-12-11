import { fail } from "./metricool-buffer-intent-errors.js";
import { validReference } from "./metricool-buffer-intent-validation.js";
import { requireVerifiedProviderOutcome } from "./metricool-buffer-intent-provider-verification.js";

export function createMetricoolMethods({ withIntent, record, now, verifyProviderOutcome }) {
  return {
    async recordMetricoolOutcome({ intentId, outcome, evidenceRef } = {}) {
      return withIntent(intentId, async intent => {
        if (intent.state !== "metricool_pending") fail("invalid_transition", "Resultado Metricool já registrado ou intenção não está aguardando.");
        if (outcome === "published") {
          await requireVerifiedProviderOutcome(verifyProviderOutcome, { provider: "metricool", intent, resolution: "metricool_published" });
          intent.state = "metricool_published";
          record(intent, "metricool_published");
        } else if (outcome === "rejected_before_send") {
          if (!validReference(evidenceRef)) fail("evidence_required", "A referência da rejeição anterior ao envio é obrigatória.");
          await requireVerifiedProviderOutcome(verifyProviderOutcome, { provider: "metricool", intent, resolution: "metricool_rejected_before_send" });
          intent.state = "metricool_rejected_before_send";
          intent.metricoolEvidenceRef = evidenceRef.trim();
          record(intent, "metricool_rejected_before_send", { evidenceRef: evidenceRef.trim() });
        } else if (outcome === "timeout" || outcome === "network_error" || outcome === "ambiguous") {
          intent.state = "reconciliation_required";
          const at = now();
          intent.pause = { provider: "metricool", outcome, at };
          record(intent, "metricool_ambiguous", { outcome }, at);
        } else {
          fail("invalid_outcome", "Resultado Metricool não reconhecido; trate-o como ambíguo.");
        }
      });
    },
  };
}
