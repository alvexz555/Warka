import { fail } from "./metricool-buffer-intent-errors.js";
import { validLocalId, validReference, validateStoredIntent } from "./metricool-buffer-intent-validation.js";
import { assessReadOnlyReconciliation } from "./metricool-buffer-intent-readonly-reconciliation.js";
import { requireVerifiedProviderOutcome } from "./metricool-buffer-intent-provider-verification.js";

const RECONCILE_PREFIX = "CONCILIAR INTENÇÃO";

function reconciliationMatchesProvider(intent, resolution) {
  const provider = intent.state === "buffer_rejected_before_send" ? "buffer" : intent.pause?.provider;
  return (provider === "metricool" && resolution === "metricool_published") ||
    (provider === "buffer" && resolution === "buffer_accepted");
}

export function createReconciliationMethods({ store, withVerifiedIntent, now, record, verifyProviderOutcome }) {
  return {
    async getReconciliationChallenge(intentId, resolution) {
      if (!validLocalId(intentId)) fail("invalid_identity", "Identidade estável da intenção inválida.");
      const state = await store.read();
      const intent = Object.hasOwn(state.intents || {}, intentId) ? state.intents[intentId] : null;
      if (!intent) fail("not_found", "Intenção de fallback inexistente.");
      validateStoredIntent(intent, intentId);
      if (!["reconciliation_required", "buffer_rejected_before_send"].includes(intent.state) ||
          !["metricool_published", "buffer_accepted"].includes(resolution) ||
          !reconciliationMatchesProvider(intent, resolution)) {
        fail("invalid_reconciliation", "Conciliação ou resolução não permitida.");
      }
      return `${RECONCILE_PREFIX} ${intent.intentId} ${intent.payloadHash.slice(0, 12)} ${resolution}`;
    },

    async inspectReadOnlyReconciliation({ intentId, attemptId, response } = {}) {
      if (!validLocalId(intentId)) fail("invalid_identity", "Identidade estável da intenção inválida.");
      const state = await store.read();
      const intent = Object.hasOwn(state.intents || {}, intentId) ? state.intents[intentId] : null;
      if (!intent) fail("not_found", "Intenção de fallback inexistente.");
      validateStoredIntent(intent, intentId);
      if (intent.state !== "reconciliation_required" || !intent.pause?.provider ||
          !["metricool", "buffer"].includes(intent.pause.provider)) {
        fail("invalid_reconciliation", "A leitura deve corresponder ao provedor e à tentativa pausada.");
      }
      return assessReadOnlyReconciliation({ provider: intent.pause.provider, intent, attemptId, response });
    },

    async reconcile({ intentId, resolution, typedConfirmation, evidenceRef } = {}) {
      if (resolution === "no_publication_verified") {
        fail("invalid_reconciliation", "Uma referência livre ou ausência em listagem não prova que o provedor não publicou; fallback permanece bloqueado.");
      }
      return withVerifiedIntent(intentId, intent => {
        const provider = intent.state === "buffer_rejected_before_send" ? "buffer" : intent.pause?.provider;
        const attemptId = intent.pause?.attemptId || intent.fallbackAttempt?.attemptId;
        return {
          provider, resolution, verifier: verifyProviderOutcome,
          ...(provider === "buffer" ? { attemptId } : {})
        };
      }, intent => {
        const expected = `${RECONCILE_PREFIX} ${intent.intentId} ${intent.payloadHash.slice(0, 12)} ${resolution}`;
        if (!["reconciliation_required", "buffer_rejected_before_send"].includes(intent.state) ||
            !["metricool_published", "buffer_accepted"].includes(resolution) ||
            !reconciliationMatchesProvider(intent, resolution) ||
            typedConfirmation !== expected || !validReference(evidenceRef)) {
          fail("invalid_reconciliation", "Conciliação exige estado elegível, confirmação explícita e referência da verificação humana.");
        }
        const provider = intent.state === "buffer_rejected_before_send" ? "buffer" : intent.pause?.provider;
        const attemptId = intent.pause?.attemptId || intent.fallbackAttempt?.attemptId;
        if (provider === "buffer" && !validLocalId(attemptId)) {
          fail("invalid_reconciliation", "A conciliação Buffer exige identidade da tentativa persistida.");
        }
        const normalizedEvidence = evidenceRef.trim();
        return current => {
          const at = now();
          current.reconciliation = { at, resolution, evidenceRef: normalizedEvidence, payloadHash: current.payloadHash };
          current.state = resolution === "metricool_published" ? "metricool_published" : "buffer_accepted";
          record(current, "human_reconciliation", { resolution, evidenceRef: normalizedEvidence }, at);
        };
      });
    }
  };
}
