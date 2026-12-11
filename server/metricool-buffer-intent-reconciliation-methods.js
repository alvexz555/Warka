import { fail } from "./metricool-buffer-intent-errors.js";
import { validLocalId, validReference, validateStoredIntent } from "./metricool-buffer-intent-validation.js";

const RECONCILE_PREFIX = "CONCILIAR INTENÇÃO";

function reconciliationMatchesProvider(intent, resolution) {
  if (resolution === "no_publication_verified") return true;
  const provider = intent.state === "buffer_rejected_before_send" ? "buffer" : intent.pause?.provider;
  return (provider === "metricool" && resolution === "metricool_published") ||
    (provider === "buffer" && resolution === "buffer_accepted");
}

export function createReconciliationMethods({ store, withIntent, now, record }) {
  return {
    async getReconciliationChallenge(intentId, resolution) {
      if (!validLocalId(intentId)) fail("invalid_identity", "Identidade estável da intenção inválida.");
      const state = await store.read();
      const intent = Object.hasOwn(state.intents || {}, intentId) ? state.intents[intentId] : null;
      if (!intent) fail("not_found", "Intenção de fallback inexistente.");
      validateStoredIntent(intent, intentId);
      if (!["reconciliation_required", "buffer_rejected_before_send"].includes(intent.state) ||
          !["metricool_published", "buffer_accepted", "no_publication_verified"].includes(resolution) ||
          !reconciliationMatchesProvider(intent, resolution)) {
        fail("invalid_reconciliation", "Conciliação ou resolução não permitida.");
      }
      return `${RECONCILE_PREFIX} ${intent.intentId} ${intent.payloadHash.slice(0, 12)} ${resolution}`;
    },

    async reconcile({ intentId, resolution, typedConfirmation, evidenceRef } = {}) {
      return withIntent(intentId, intent => {
        const expected = `${RECONCILE_PREFIX} ${intent.intentId} ${intent.payloadHash.slice(0, 12)} ${resolution}`;
        if (!["reconciliation_required", "buffer_rejected_before_send"].includes(intent.state) ||
            !["metricool_published", "buffer_accepted", "no_publication_verified"].includes(resolution) ||
            !reconciliationMatchesProvider(intent, resolution) ||
            typedConfirmation !== expected || !validReference(evidenceRef)) {
          fail("invalid_reconciliation", "Conciliação exige estado elegível, confirmação explícita e referência da verificação humana.");
        }
        const at = now();
        intent.reconciliation = { at, resolution, evidenceRef: evidenceRef.trim(), payloadHash: intent.payloadHash };
        if (resolution === "metricool_published") intent.state = "metricool_published";
        else if (resolution === "buffer_accepted") intent.state = "buffer_accepted";
        else {
          intent.state = "fallback_needs_consent";
          intent.fallbackConsent = null;
          // Keep the last attempt as a durable sequence/identity watermark.
          intent.pause = null;
        }
        record(intent, "human_reconciliation", { resolution, evidenceRef: evidenceRef.trim() }, at);
      });
    }
  };
}
