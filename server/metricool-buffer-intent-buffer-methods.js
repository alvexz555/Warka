import { fail } from "./metricool-buffer-intent-errors.js";
import { validReference } from "./metricool-buffer-intent-validation.js";

export function createBufferMethods({ withIntent, withVerifiedIntent, record, now, verifyProviderOutcome }) {
  return {
    async recordBufferOutcome({ intentId, attemptId, outcome, providerPostId, evidenceRef } = {}) {
      if (outcome === "timeout" || outcome === "network_error" || outcome === "ambiguous") {
        return withIntent(intentId, intent => {
          if (intent.state !== "buffer_submission_claimed" || intent.fallbackAttempt?.attemptId !== attemptId) {
            fail("attempt_mismatch", "Tentativa Buffer não corresponde à reivindicação persistida.");
          }
          intent.state = "reconciliation_required";
          const at = now();
          intent.pause = { provider: "buffer", outcome, attemptId, at };
          record(intent, "buffer_ambiguous", { attemptId, outcome }, at);
        });
      }
      if (outcome !== "accepted" && outcome !== "rejected_before_send") {
        fail("invalid_outcome", "Resultado Buffer não reconhecido; trate-o como ambíguo.");
      }
      if (outcome === "accepted" && !validReference(providerPostId)) {
        fail("provider_reference_required", "ID retornado pelo Buffer é obrigatório para registrar aceitação.");
      }
      if (outcome === "rejected_before_send" && !validReference(evidenceRef)) {
        fail("evidence_required", "A referência da rejeição anterior ao envio é obrigatória.");
      }
      const resolution = outcome === "accepted" ? "buffer_accepted" : "buffer_rejected_before_send";
      const claimedProviderPostId = outcome === "accepted" ? providerPostId.trim() : null;
      const normalizedEvidence = outcome === "rejected_before_send" ? evidenceRef.trim() : null;
      return withVerifiedIntent(intentId, {
        provider: "buffer", resolution, attemptId, verifier: verifyProviderOutcome,
        ...(claimedProviderPostId ? { claimedProviderPostId } : {})
      }, intent => {
        if (intent.state !== "buffer_submission_claimed" || intent.fallbackAttempt?.attemptId !== attemptId) {
          fail("attempt_mismatch", "Tentativa Buffer não corresponde à reivindicação persistida.");
        }
        return current => {
          current.state = resolution;
          if (claimedProviderPostId) current.bufferPostId = claimedProviderPostId;
          if (normalizedEvidence) current.bufferEvidenceRef = normalizedEvidence;
          record(current, resolution, {
            attemptId,
            ...(claimedProviderPostId ? { providerPostId: claimedProviderPostId } : {}),
            ...(normalizedEvidence ? { evidenceRef: normalizedEvidence } : {})
          });
        };
      });
    },
  };
}
