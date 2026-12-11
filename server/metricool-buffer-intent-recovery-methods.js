import { fail } from "./metricool-buffer-intent-errors.js";
import { isRecord } from "./metricool-buffer-intent-payload.js";
import { validLocalId, validateStoredIntent } from "./metricool-buffer-intent-validation.js";

export function createRecoveryMethods({ store, withIntent, now, record }) {
  const recoveryChallenge = intent => `RECUPERAR PARA CONCILIAÇÃO ${intent.intentId} ${intent.payloadHash.slice(0, 12)} ${intent.state}`;
  return {
    async getRecoveryChallenge(intentId) {
      if (!validLocalId(intentId)) fail("invalid_identity", "Identidade estável da intenção inválida.");
      const state = await store.read();
      if (!isRecord(state.intents)) fail("corrupt_store", "Mapa de intenções inválido; bloqueado por segurança.");
      const intent = Object.hasOwn(state.intents, intentId) ? state.intents[intentId] : null;
      if (!intent) fail("not_found", "Intenção de fallback inexistente.");
      validateStoredIntent(intent, intentId);
      if (!["metricool_pending", "buffer_submission_claimed"].includes(intent.state)) {
        fail("recovery_not_eligible", "Somente estados de envio ainda ativos podem ser pausados para conciliação.");
      }
      return recoveryChallenge(intent);
    },

    async recoverStuckIntent({ intentId, typedConfirmation } = {}) {
      return withIntent(intentId, intent => {
        if (!["metricool_pending", "buffer_submission_claimed"].includes(intent.state) ||
            typedConfirmation !== recoveryChallenge(intent)) {
          fail("invalid_recovery", "Recuperação exige estado ativo e confirmação explícita vinculada à intenção.");
        }
        const fromState = intent.state;
        const provider = fromState === "metricool_pending" ? "metricool" : "buffer";
        const at = now();
        intent.state = "reconciliation_required";
        intent.pause = {
          provider,
          outcome: "manual_recovery_requested",
          ...(provider === "buffer" && intent.fallbackAttempt?.attemptId
            ? { attemptId: intent.fallbackAttempt.attemptId }
            : {}),
          at
        };
        intent.fallbackConsent = null;
        record(intent, "manual_recovery_to_reconciliation", { provider, fromState }, at);
      });
    },

  };
}
