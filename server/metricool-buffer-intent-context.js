import { fail } from "./metricool-buffer-intent-errors.js";
import { isRecord, canonical, digest } from "./metricool-buffer-intent-payload.js";
import { validLocalId, validateStoredIntent, snapshot } from "./metricool-buffer-intent-validation.js";
import { requireVerifiedProviderOutcome } from "./metricool-buffer-intent-provider-verification.js";
import { supportsVerifiedAtomicUpdates } from "./buffer-store.js";

const CONSENT_PREFIX = "PUBLICAR NO BUFFER";

export function createIntentContext({ store, clock }) {
  const now = () => {
    const value = clock();
    const date = value instanceof Date ? value : new Date(value);
    if (!Number.isFinite(date.getTime())) fail("clock_invalid", "Relógio inválido.");
    return date.toISOString();
  };
  const withIntent = async (intentId, mutate, atomic = false, updateOptions) => {
    if (!validLocalId(intentId)) fail("invalid_identity", "Identidade estável da intenção inválida.");
    const update = atomic ? store.atomicUpdate : store.update;
    if (typeof update !== "function") fail("atomic_update_unavailable", "O armazenamento não garante comparação e gravação atômicas; verificação bloqueada.");
    let result;
    await update.call(store, async state => {
      if (!isRecord(state.intents)) fail("corrupt_store", "Mapa de intenções inválido; bloqueado por segurança.");
      const intent = state.intents[intentId];
      if (!intent) fail("not_found", "Intenção de fallback inexistente.");
      validateStoredIntent(intent, intentId);
      result = await mutate(intent);
      intent.revision = (Number.isSafeInteger(intent.revision) ? intent.revision : 0) + 1;
      intent.updatedAt = now();
      result = result === undefined ? intent : result;
    }, updateOptions);
    return snapshot(result);
  };
  const withVerifiedIntent = async (intentId, verification, prepare, onConflict) => {
    // Do not trust a request-supplied brand or an arbitrary store's atomicUpdate.
    // Only the server's built-in stores have a protected, persisted generation.
    if (!supportsVerifiedAtomicUpdates(store) || typeof store.readWithGeneration !== "function" ||
        typeof store.atomicUpdate !== "function") {
      fail("atomic_update_unavailable", "Verificação bloqueada: armazenamento sem CAS e geração confiáveis do servidor.");
    }
    if (!validLocalId(intentId)) fail("invalid_identity", "Identidade estável da intenção inválida.");
    const { state, generation } = await store.readWithGeneration();
    if (!Number.isSafeInteger(generation) || generation <= 0 || !isRecord(state?.intents)) {
      fail("atomic_update_unavailable", "Verificação bloqueada até haver uma geração persistida e confiável no armazenamento.");
    }
    const intent = state.intents[intentId];
    if (!intent) fail("not_found", "Intenção de fallback inexistente.");
    validateStoredIntent(intent, intentId);
    const expected = snapshot(intent);
    const expectedRevision = Number.isSafeInteger(expected.revision) ? expected.revision : 0;
    const expectedHash = digest(expected);
    // All transition/input checks are performed before external verification. The
    // returned closure is local-only and runs after generation + snapshot comparison.
    const apply = prepare(expected);
    if (typeof apply !== "function") fail("invalid_transition", "Preparação de transição inválida.");
    const resolvedVerification = typeof verification === "function" ? verification(expected) : verification;
    await requireVerifiedProviderOutcome(resolvedVerification.verifier, {
      provider: resolvedVerification.provider,
      intent: expected,
      resolution: resolvedVerification.resolution,
      ...(resolvedVerification.attemptId ? { attemptId: resolvedVerification.attemptId } : {}),
      ...(resolvedVerification.claimedProviderPostId ? { claimedProviderPostId: resolvedVerification.claimedProviderPostId } : {})
    });
    try {
      return await withIntent(intentId, current => {
        if (current.state !== expected.state || current.payloadHash !== expected.payloadHash ||
            (Number.isSafeInteger(current.revision) ? current.revision : 0) !== expectedRevision ||
            digest(current) !== expectedHash || canonical(current) !== canonical(expected)) {
          if (onConflict) onConflict(current, expected);
          fail("concurrent_state_change", "A intenção mudou durante a verificação; nenhuma transição foi aplicada.");
        }
        return apply(current);
      }, true, { expectedGeneration: generation });
    } catch (error) {
      if (error?.code === "ERR_BUFFER_STORE_GENERATION_CHANGED") {
        let currentState = null;
        try { currentState = await store.read(); } catch {}
        const current = currentState?.intents?.[intentId];
        if (onConflict && current) onConflict(current, expected);
        fail("concurrent_state_change", "O armazenamento mudou durante a verificação (incluindo remoção/recriação); nenhuma transição foi aplicada.");
      }
      throw error;
    }
  };

  const record = (intent, type, details = {}, at = now()) => {
    intent.history.push({ at, type, ...details });
  };
  const challenge = intent => `${CONSENT_PREFIX} ${intent.intentId} ${intent.payloadHash.slice(0, 12)}`;

  return { store, now, withIntent, withVerifiedIntent, record, challenge };
}
