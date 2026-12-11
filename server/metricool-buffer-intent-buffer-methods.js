import { fail } from "./metricool-buffer-intent-errors.js";
import { validReference } from "./metricool-buffer-intent-validation.js";
import { requireVerifiedProviderOutcome } from "./metricool-buffer-intent-provider-verification.js";

export function createBufferMethods({ withIntent, record, now, verifyProviderOutcome }) {
  return {
    async recordBufferOutcome({ intentId, attemptId, outcome, providerPostId, evidenceRef } = {}) {
      return withIntent(intentId, async intent => {
        if (intent.state !== "buffer_submission_claimed" || intent.fallbackAttempt?.attemptId !== attemptId) {
          fail("attempt_mismatch", "Tentativa Buffer não corresponde à reivindicação persistida.");
        }
        if (outcome === "accepted") {
          if (!validReference(providerPostId)) fail("provider_reference_required", "ID retornado pelo Buffer é obrigatório para registrar aceitação.");
          await requireVerifiedProviderOutcome(verifyProviderOutcome, { provider: "buffer", intent, resolution: "buffer_accepted", attemptId, claimedProviderPostId: providerPostId.trim() });
          intent.state = "buffer_accepted";
          intent.bufferPostId = providerPostId.trim();
          record(intent, "buffer_accepted", { attemptId, providerPostId: providerPostId.trim() });
        } else if (outcome === "rejected_before_send") {
          if (!validReference(evidenceRef)) fail("evidence_required", "A referência da rejeição anterior ao envio é obrigatória.");
          await requireVerifiedProviderOutcome(verifyProviderOutcome, { provider: "buffer", intent, resolution: "buffer_rejected_before_send", attemptId });
          intent.state = "buffer_rejected_before_send";
          intent.bufferEvidenceRef = evidenceRef.trim();
          record(intent, "buffer_rejected_before_send", { attemptId, evidenceRef: evidenceRef.trim() });
        } else if (outcome === "timeout" || outcome === "network_error" || outcome === "ambiguous") {
          intent.state = "reconciliation_required";
          const at = now();
          intent.pause = { provider: "buffer", outcome, attemptId, at };
          record(intent, "buffer_ambiguous", { attemptId, outcome }, at);
        } else {
          fail("invalid_outcome", "Resultado Buffer não reconhecido; trate-o como ambíguo.");
        }
      });
    },
  };
}
