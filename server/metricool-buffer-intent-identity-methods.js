import { fail } from "./metricool-buffer-intent-errors.js";
import { isRecord, normalizePayload, digest } from "./metricool-buffer-intent-payload.js";
import { validLocalId, validReference, validateStoredIntent, sameSourceDestination, snapshot } from "./metricool-buffer-intent-validation.js";

export function createIdentityMethods({ store, now }) {
  return {
    async create({ intentId, sourceId, bufferPayload } = {}) {
      if (!validLocalId(intentId) || !validReference(sourceId)) {
        fail("invalid_identity", "Identidade estável da intenção e origem são obrigatórias.");
      }
      sourceId = sourceId.trim();
      const immutablePayload = normalizePayload(bufferPayload);
      const payloadHash = digest(immutablePayload);
      let result;
      await store.update(async state => {
        if (!isRecord(state.intents)) fail("corrupt_store", "Mapa de intenções inválido; bloqueado por segurança.");

        // Validate the whole index before relying on it for uniqueness. The store's
        // update transaction serializes this check with insertion across writers.
        let sourceDestinationMatches = 0;
        for (const [storedId, storedIntent] of Object.entries(state.intents)) {
          validateStoredIntent(storedIntent, storedId);
          if (sameSourceDestination(storedIntent, sourceId, immutablePayload)) sourceDestinationMatches += 1;
        }
        if (sourceDestinationMatches > 1) {
          fail("duplicate_source_destination", "O armazenamento já contém intenções duplicadas para esta origem e destino.");
        }

        const existing = Object.hasOwn(state.intents, intentId) ? state.intents[intentId] : null;
        if (existing) {
          if (existing.sourceId !== sourceId || existing.payloadHash !== payloadHash) {
            fail("idempotency_conflict", "A identidade já existe com origem ou conteúdo diferente.");
          }
          result = existing;
          return;
        }
        if (sourceDestinationMatches === 1) {
          fail("source_destination_conflict", "Já existe uma intenção para esta origem e destino.");
        }
        const timestamp = now();
        const intent = {
          version: 1,
          revision: 0,
          intentId,
          sourceId: sourceId.trim(),
          state: "metricool_pending",
          bufferPayload: immutablePayload,
          payloadHash,
          fallbackConsent: null,
          fallbackAttempt: null,
          createdAt: timestamp,
          updatedAt: timestamp,
          history: [{ at: timestamp, type: "created", payloadHash }]
        };
        state.intents[intentId] = intent;
        result = intent;
      });
      return snapshot(result);
    },

    async get(intentId) {
      if (!validLocalId(intentId)) fail("invalid_identity", "Identidade estável da intenção inválida.");
      const state = await store.read();
      if (!isRecord(state.intents)) fail("corrupt_store", "Mapa de intenções inválido; bloqueado por segurança.");
      const intent = Object.hasOwn(state.intents, intentId) ? state.intents[intentId] : null;
      if (!intent) return null;
      validateStoredIntent(intent, intentId);
      return snapshot(intent);
    },
  };
}
