import { fail } from "./metricool-buffer-intent-errors.js";
import { isRecord } from "./metricool-buffer-intent-payload.js";
import { validLocalId, validateStoredIntent, snapshot } from "./metricool-buffer-intent-validation.js";

const CONSENT_PREFIX = "PUBLICAR NO BUFFER";

export function createIntentContext({ store, clock }) {
  const now = () => {
    const value = clock();
    const date = value instanceof Date ? value : new Date(value);
    if (!Number.isFinite(date.getTime())) fail("clock_invalid", "Relógio inválido.");
    return date.toISOString();
  };
  const withIntent = async (intentId, mutate) => {
    if (!validLocalId(intentId)) fail("invalid_identity", "Identidade estável da intenção inválida.");
    let result;
    await store.update(async state => {
      if (!isRecord(state.intents)) fail("corrupt_store", "Mapa de intenções inválido; bloqueado por segurança.");
      const intent = state.intents[intentId];
      if (!intent) fail("not_found", "Intenção de fallback inexistente.");
      validateStoredIntent(intent, intentId);
      result = await mutate(intent);
      intent.updatedAt = now();
      result = result === undefined ? intent : result;
    });
    return snapshot(result);
  };
  const record = (intent, type, details = {}, at = now()) => {
    intent.history.push({ at, type, ...details });
  };
  const challenge = intent => `${CONSENT_PREFIX} ${intent.intentId} ${intent.payloadHash.slice(0, 12)}`;

  return { store, now, withIntent, record, challenge };
}
