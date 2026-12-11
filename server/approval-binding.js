import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

const DEFAULT_TTL_MS = 90_000;
const MAX_TTL_MS = 120_000;
const DEFAULT_MAX_RECORDS = 1_000;
const MAX_RECORDS = 10_000;
const ID_PATTERN = /^[A-Za-z0-9_-]{1,256}$/;
const HASH_PATTERN = /^[a-f0-9]{64}$/;
const IMAGE_LIMIT = 10 * 1024 * 1024;
const VIDEO_LIMIT = 50 * 1024 * 1024;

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

/** Inspect exact upload bytes; the extension is only an allow-listed hint, not MIME proof. */
export function inspectMediaBytes({ filename, kind, bytes }) {
  if (typeof filename !== "string" || filename.length > 128 || !/^[A-Za-z0-9._-]+$/.test(filename) ||
      !Buffer.isBuffer(bytes) || bytes.length === 0) throw new TypeError("Invalid media bytes");
  const lower = filename.toLowerCase();
  let mimeType;
  if (kind === "image") {
    const jpg = /\.jpe?g$/.test(lower) && bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    const png = /\.png$/.test(lower) && bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    if (bytes.length > IMAGE_LIMIT || !(jpg || png)) throw new TypeError("Invalid image media");
    mimeType = jpg ? "image/jpeg" : "image/png";
  } else if (kind === "video") {
    const mp4 = /\.mp4$/.test(lower) && bytes.length >= 12 && bytes.toString("ascii", 4, 8) === "ftyp";
    if (bytes.length > VIDEO_LIMIT || !mp4) throw new TypeError("Invalid video media");
    mimeType = "video/mp4";
  } else throw new TypeError("Invalid media kind");
  return { mimeType, byteLength: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
}

/** Build a canonical snapshot from the byte source that the server actually holds. */
export function createMediaIntegritySnapshot({ binding: rawBinding, asset, filename, organizationId, bytes }) {
  const sourceBinding = rawBinding && typeof rawBinding === "object" ? Object.fromEntries(Object.entries(rawBinding).filter(([key]) => key !== "version")) : rawBinding;
  const binding = normalizeBinding(sourceBinding);
  if (!binding.media || !asset || asset.id !== binding.media.id || asset.kind !== binding.media.kind ||
      typeof organizationId !== "string" || organizationId !== binding.accountId) {
    throw new TypeError("Media does not match its approval binding");
  }
  const inspected = inspectMediaBytes({ filename, kind: asset.kind, bytes });
  if (!equalDigest(inspected.sha256, binding.media.sha256)) throw new TypeError("Media digest mismatch");
  const snapshot = {
    version: 1,
    asset: { id: asset.id, kind: asset.kind },
    media: { sha256: inspected.sha256, mimeType: inspected.mimeType, byteLength: inspected.byteLength },
    organizationId,
    provider: binding.provider,
    accountId: binding.accountId,
    channelId: binding.channelId,
    text: binding.text,
    mode: binding.mode,
    scheduledAt: binding.scheduledAt,
    schedulingType: binding.schedulingType
  };
  return { ...snapshot, snapshotHash: digest(snapshot) };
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
export function createApprovalBinding({ clock = () => Date.now(), ttlMs = DEFAULT_TTL_MS, maxRecords = DEFAULT_MAX_RECORDS, verifyHumanProof = null, verifyMediaIntegrity = null, dispatchers = null } = {}) {
  if (!Number.isSafeInteger(ttlMs) || ttlMs < 1 || ttlMs > MAX_TTL_MS) throw new TypeError("Invalid approval TTL");
  if (!Number.isSafeInteger(maxRecords) || maxRecords < 1 || maxRecords > MAX_RECORDS) throw new TypeError("Invalid approval record limit");
  // Dispatch authority is supplied only by trusted server configuration. Copy
  // data properties into a private, frozen registry; never retain a mutable
  // object that a caller could later change.
  const trustedDispatchers = Object.create(null);
  if (dispatchers !== null) {
    if (!dispatchers || typeof dispatchers !== "object" || Array.isArray(dispatchers) ||
        ![Object.prototype, null].includes(Object.getPrototypeOf(dispatchers))) {
      throw new TypeError("Invalid trusted dispatcher registry");
    }
    for (const key of Reflect.ownKeys(dispatchers)) {
      if (typeof key !== "string" || !["buffer", "metricool"].includes(key)) {
        throw new TypeError("Invalid trusted dispatcher provider");
      }
      const descriptor = Object.getOwnPropertyDescriptor(dispatchers, key);
      if (!descriptor || !Object.hasOwn(descriptor, "value") || typeof descriptor.value !== "function") {
        throw new TypeError("Invalid trusted dispatcher");
      }
      trustedDispatchers[key] = descriptor.value;
    }
  }
  Object.freeze(trustedDispatchers);
  const records = new Map();

  function removeExpiredRecords(now) {
    for (const [id, record] of records) {
      if (record.expiresAt <= now) records.delete(id);
    }
  }

  async function integrityHash(binding) {
    if (!binding.media) return null;
    if (typeof verifyMediaIntegrity !== "function") fail("media_integrity_unavailable", 503);
    let evidence;
    try {
      evidence = await verifyMediaIntegrity({ asset: binding.media, accountId: binding.accountId, channelId: binding.channelId, binding });
    } catch { fail("media_integrity_unavailable", 503); }
    if (!evidence || typeof evidence !== "object" || !Buffer.isBuffer(evidence.bytes)) fail("media_integrity_unavailable", 503);
    try {
      return createMediaIn