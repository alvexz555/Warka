import { fail } from "./metricool-buffer-intent-errors.js";
import { isRecord, normalizePayload, digest, canonical } from "./metricool-buffer-intent-payload.js";
import { validateIntentHistory } from "./metricool-buffer-intent-history-validation.js";

const TERMINAL_STATES = new Set(["metricool_published", "buffer_accepted"]);
const INTENT_STATES = new Set([
  "metricool_pending", "metricool_rejected_before_send", "reconciliation_required",
  "fallback_needs_consent", "fallback_ready", "buffer_submission_claimed",
  "buffer_rejected_before_send", ...TERMINAL_STATES
]);

export function validReference(value) {
  return typeof value === "string" && value.trim().length >= 1 && value.trim().length <= 500;
}

export function validLocalId(value) {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$/.test(value);
}

function isCanonicalBufferPayload(value) {
  try {
    return isRecord(value) && canonical(normalizePayload(value)) === canonical(value);
  } catch {
    return false;
  }
}

export function validateStoredIntent(intent, key) {
  try {
    if (!isRecord(intent) || intent.version !== 1 ||
        (intent.revision !== undefined && (!Number.isSafeInteger(intent.revision) || intent.revision < 0)) ||
        intent.intentId !== key || !validLocalId(key) ||
        !validReference(intent.sourceId) || intent.sourceId !== intent.sourceId.trim() ||
        !INTENT_STATES.has(intent.state) || typeof intent.payloadHash !== "string" ||
        !/^[a-f0-9]{64}$/.test(intent.payloadHash) || !isCanonicalBufferPayload(intent.bufferPayload) ||
        digest(intent.bufferPayload) !== intent.payloadHash) throw new Error("Invalid intent fields");
    validateIntentHistory(intent);
    const allowed = new Set([
      "version", "revision", "intentId", "sourceId", "state", "bufferPayload", "payloadHash", "fallbackConsent",
      "fallbackAttempt", "createdAt", "updatedAt", "history", "metricoolEvidenceRef", "bufferEvidenceRef",
      "bufferPostId", "pause", "reconciliation"
    ]);
    if (Object.keys(intent).some(keyName => !allowed.has(keyName))) throw new Error("Unexpected intent field");
  } catch {
    fail("corrupt_intent", "Registro de intenção inválido; bloqueado por segurança.");
  }
  return intent;
}

export function sameSourceDestination(intent, sourceId, payload) {
  return intent.sourceId === sourceId && intent.bufferPayload.organizationId === payload.organizationId &&
    intent.bufferPayload.channelId === payload.channelId;
}

export function snapshot(intent) {
  return structuredClone(intent);
}
