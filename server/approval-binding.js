import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

const DEFAULT_TTL_MS = 90_000;
const MAX_TTL_MS = 120_000;
const DEFAULT_MAX_RECORDS = 1_000;
const MAX_RECORDS = 10_000;
const ID_PATTERN = /^[A-Za-z0-9_-]{1,256}$/;
const HASH_PATTERN = /^[a-f0-9]{64}$/;

function fail(code, status = 403) {
  const error = new Error("A aprovação vinculada não está disponível ou não corresponde à publicação.");
  error.name = "ApprovalBindingError";
  error.code = code;
  error.status = status;
  throw error;
}

function canonical(value) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number" && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (!value || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) fail("invalid_payload", 400);
  const keys = Object.keys(value).sort();
  return `{${keys.map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
}

function normalizeBinding(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) fail("invalid_payload", 400);
  const allowed = new Set(["provider", "accountId", "channelId", "text", "mode", "scheduledAt", "schedulingType", "media"]);
  if (Object.keys(input).some(key => !allowed.has(key))) fail("invalid_payload", 400);
  const { provider, accountId, channelId, text, mode, scheduledAt, schedulingType, media } = input;
  if (!(["buffer", "metricool"].includes(provider)) || typeof accountId !== "string" || !ID_PATTERN.test(accountId) ||
      typeof channelId !== "string" || !ID_PATTERN.test(channelId) || typeof text !== "string" || !text.trim() || text.length > 10_000 ||
      !["addToQueue", "customScheduled"].includes(mode) || !["automatic", "notification"].includes(schedulingType)) {
    fail("invalid_payload", 400);
  }
  if (mode === "addToQueue" && scheduledAt !== null) fail("invalid_payload", 400);
  if (mode === "customScheduled" && (typeof scheduledAt !== "string" || !Number.isFinite(Date.parse(scheduledAt)) || new Date(Date.parse(scheduledAt)).toISOString() !== scheduledAt)) {
    fail("invalid_payload", 400);
  }
  let normalizedMedia = null;
  if (media !== null) {
    if (!media || typeof media !== "object" || Array.isArray(media) ||
        Object.keys(media).some(key => !["id", "kind", "sha256"].includes(key)) ||
        !ID_PATTERN.test(media.id || "") || !["image", "video"].includes(media.kind) || !HASH_PATTERN.test(media.sha256 || "")) {
      fail("media_integrity_missing", 400);
    }
    normalizedMedia = { id: media.id, kind: media.kind, sha256: media.sha256 };
  }
  return { version: 1, provider, accountId, channelId, text, mode, scheduledAt, schedulingType, media: normalizedMedia };
}

function digest(value) {
  return createHash("sha256").update(canonical(value), "utf8").digest("hex");
}
function equalDigest(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || !HASH_PATTERN.test(a) || !HASH_PATTERN.test(b)) return false;
  return timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
}

/**
 * In-memory, single-process approval ceremony primitive. A challenge is not human proof:
 * production callers must supply a real verifier (for example, a registered WebAuthn
 * credential) before authorization can succeed. Restarting the process invalidates all
 * outstanding challenges, intentionally failing closed.
 */
export function createApprovalBinding({ clock = () => Date.now(), ttlMs = DEFAULT_TTL_MS, maxRecords = DEFAULT_MAX_RECORDS, verifyHumanProof = null, verifyMediaIntegrity = null } = {}) {
  if (!Number.isSafeInteger(ttlMs) || ttlMs < 1 || ttlMs > MAX_TTL_MS) throw new TypeError("Invalid approval TTL");
  if (!Number.isSafeInteger(maxRecords) || maxRecords < 1 || maxRecords > MAX_RECORDS) throw new TypeError("Invalid approval record limit");
  const records = new Map();

  function removeExpiredRecords(now) {
    for (const [id, record] of records) {
      if (record.expiresAt <= now) records.delete(id);
    }
  }

  async function issue({ binding: input, actorId }) {
    const binding = normalizeBinding(input);
    if (typeof actorId !== "string" || !actorId.trim() || actorId.length > 256) fail("actor_required", 401);
    if (binding.media) {
      let verified = false;
      try { verified = typeof verifyMediaIntegrity === "function" && await verifyMediaIntegrity({ asset: binding.media, accountId: binding.accountId, channelId: binding.channelId }); } catch {}
      if (verified !== true) fail("media_integrity_unavailable", 503);
    }
    const now = clock();
    // Bound process-local memory when authenticated clients request approvals
    // but never consume them. Expired approvals (including completed ones) no
    // longer need storage; a full live store fails closed instead of growing.
    removeExpiredRecords(now);
    if (records.size >= maxRecords) fail("approval_capacity", 503);
    const approvalId = randomBytes(32).toString("base64url");
    const bindingHash = digest(binding);
    records.set(approvalId, { approvalId, actorId, binding, bindingHash, createdAt: now, expiresAt: now + ttlMs, state: "pending", idempotencyKey: null, result: undefined });
    return { approvalId, bindingHash, expiresAt: new Date(now + ttlMs).toISOString() };
  }

  async function authorize({ approvalId, actorId, proof }) {
    const record = records.get(approvalId);
    if (!record || record.state !== "pending") fail("challenge_unavailable", 409);
    if (record.expiresAt <= clock()) { record.state = "expired"; fail("challenge_expired", 410); }
    if (record.actorId !== actorId) fail("actor_mismatch", 403);
    if (typeof verifyHumanProof !== "function") fail("human_proof_unavailable", 503);
    let valid = false;
    try { valid = await verifyHumanProof({ proof, actorId, challengeId: approvalId, bindingHash: record.bindingHash, expiresAt: record.expiresAt }); } catch {}
    if (valid !== true || record.state !== "pending" || record.expiresAt <= clock()) fail("human_proof_invalid", 403);
    record.state = "approved";
    return { approvalId, bindingHash: record.bindingHash, expiresAt: new Date(record.expiresAt).toISOString() };
  }

  function revoke({ approvalId, actorId }) {
    const record = records.get(approvalId);
    if (!record || record.actorId !== actorId || !["pending", "approved"].includes(record.state)) return false;
    record.state = "revoked";
    return true;
  }

  async function consume({ approvalId, actorId, binding: input, idempotencyKey, dispatch }) {
    const record = records.get(approvalId);
    if (!record) fail("challenge_unavailable", 409);
    if (record.actorId !== actorId) fail("actor_mismatch", 403);
    if (record.expiresAt <= clock() && record.state !== "completed") { record.state = "expired"; fail("challenge_expired", 410); }
    const binding = normalizeBinding(input);
    if (binding.media) {
      let verified = false;
      try { verified = typeof verifyMediaIntegrity === "function" && await verifyMediaIntegrity({ asset: binding.media, accountId: binding.accountId, channelId: binding.channelId }); } catch {}
      if (verified !== true) fail("media_integrity_unavailable", 503);
    }
    const hash = digest(binding);
    if (!equalDigest(hash, record.bindingHash)) fail("payload_changed", 409);
    if (typeof idempotencyKey !== "string" || !/^[A-Za-z0-9._:-]{16,128}$/.test(idempotencyKey)) fail("idempotency_key_required", 400);
    if (record.state === "completed") {
      if (record.idempotencyKey !== idempotencyKey) fail("replay_conflict", 409);
      return record.result;
    }
    if (record.state !== "approved") fail(record.state === "in_flight" ? "approval_in_flight" : "approval_not_ready", 409);
    if (typeof dispatch !== "function") fail("dispatch_unavailable", 503);
    record.state = "in_flight";
    record.idempotencyKey = idempotencyKey;
    try {
      const result = await dispatch(binding, idempotencyKey);
      record.result = result;
      record.state = "completed";
      return result;
    } catch (error) {
      record.state = "indeterminate";
      throw error;
    }
  }

  return Object.freeze({ issue, authorize, revoke, consume });
}

export { normalizeBinding as normalizeApprovalBinding };
