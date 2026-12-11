import { fail } from "./metricool-buffer-intent-errors.js";
import { isRecord } from "./metricool-buffer-intent-payload.js";
import { validLocalId, validateStoredIntent } from "./metricool-buffer-intent-validation.js";
import { requireVerifiedProviderOutcome } from "./metricool-buffer-intent-provider-verification.js";

export function createFallbackMethods({ store, withIntent, now, record, challenge, verifyProviderOutcome }) {
  const requireMetricoolRejection = intent => requireVerifiedProviderOutcome(verifyProviderOutcome, {
    provider: "metricool", intent, resolution: "metricool_rejected_before_send"
  });
  return {
    async getFallbackConsentChallenge(intentId) {
      if (!validLocalId(intentId)) fail("invalid_identity", "Identidade estável da intenção inválida.");
      const state = await store.read();
      const intent = Object.hasOwn(state.intents || {}, intentId) ? state.intents[intentId] : null;
      if (!intent) fail("not_found", "Intenção de fallback inexistente.");
      validateStoredIntent(intent, intentId);
      if (!["metricool_rejected_before_send", "fallback_needs_consent"].includes(intent.state)) {
        fail("fallback_not_eligible", "Fallback exige rejeição Metricool anterior ao envio ou conciliação humana concluída.");
      }
      await requireMetricoolRejection(intent);
      return challenge(intent);
    },

    async authorizeFallback({ intentId, typedConfirmation } = {}) {
      return withIntent(intentId, async intent => {
        if (!["metricool_rejected_before_send", "fallback_needs_consent"].includes(intent.state)) {
          fail("fallback_not_eligible", "Fallback bloqueado até rejeição definitiva ou conciliação humana.");
        }
        if (typedConfirmation !== challenge(intent)) fail("consent_required", "Confirmação explícita não corresponde a esta intenção e conteúdo.");
        await requireMetricoolRejection(intent);
        const at = now();
        intent.fallbackConsent = { at, payloadHash: intent.payloadHash, method: "typed_challenge" };
        intent.state = "fallback_ready";
        record(intent, "fallback_consent_granted", { payloadHash: intent.payloadHash }, at);
      });
    },

    async claimFallback({ intentId, attemptId } = {}) {
      if (!validLocalId(attemptId)) {
        fail("invalid_attempt", "Identidade estável da tentativa é obrigatória.");
      }
      return withIntent(intentId, async intent => {
        if (intent.state === "buffer_submission_claimed" && intent.fallbackAttempt?.attemptId === attemptId) {
          fail("attempt_already_claimed", "Esta tentativa já foi reivindicada; nenhum novo despacho foi autorizado.");
        }
        if (intent.state !== "fallback_ready" || !intent.fallbackConsent || intent.fallbackConsent.payloadHash !== intent.payloadHash) {
          fail("fallback_not_authorized", "Envio Buffer bloqueado: falta consentimento vigente para este conteúdo.");
        }
        await requireMetricoolRejection(intent);
        if (intent.history.some(event => event.type === "buffer_attempt_claimed" && event.attemptId === attemptId)) {
          fail("attempt_reused", "Identidade de tentativa já utilizada; gere uma nova identidade.");
        }
        const previousSequence = intent.history.reduce((maximum, event) =>
          event.type === "buffer_attempt_claimed" && Number.isSafeInteger(event.sequence) && event.sequence > maximum
            ? event.sequence
            : maximum,
          Number.isSafeInteger(intent.fallbackAttempt?.sequence) ? intent.fallbackAttempt.sequence : 0
        );
        const sequence = previousSequence + 1;
        const at = now();
        intent.fallbackAttempt = { attemptId, sequence, claimedAt: at, payloadHash: intent.payloadHash };
        intent.state = "buffer_submission_claimed";
        record(intent, "buffer_attempt_claimed", { attemptId, sequence, payloadHash: intent.payloadHash }, at);
        return { intentId, state: intent.state, attemptId, payloadHash: intent.payloadHash };
      });
    },
  };
}
