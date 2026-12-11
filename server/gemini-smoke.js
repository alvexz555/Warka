const PREFIX = "[warka-gemini-smoke]";
const PROMPT = "Responda apenas com: OK.";
const MAX_WINDOW_MS = 5 * 60 * 1000;
const PROVIDER_CODES = new Set([
  "INVALID_ARGUMENT", "UNAUTHENTICATED", "PERMISSION_DENIED", "NOT_FOUND",
  "RESOURCE_EXHAUSTED", "FAILED_PRECONDITION", "ABORTED", "OUT_OF_RANGE",
  "UNIMPLEMENTED", "INTERNAL", "UNAVAILABLE", "DATA_LOSS", "CANCELLED",
  "UNKNOWN", "DEADLINE_EXCEEDED"
]);
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;

function parseExpiry(value, now) {
  if (typeof value !== "string" || !ISO_TIMESTAMP.test(value)) return null;
  const expiry = Date.parse(value);
  if (!Number.isFinite(expiry) || expiry <= now || expiry - now > MAX_WINDOW_MS) return null;
  return expiry;
}

function safeStatus(value) {
  return Number.isInteger(value) && value >= 400 && value <= 599 ? value : null;
}

function safeProviderCode(value) {
  return typeof value === "string" && PROVIDER_CODES.has(value) ? value : null;
}

/**
 * Builds a process-local, single-shot startup smoke check. It has no HTTP route;
 * callers must pass the one timestamped startup flag explicitly.
 */
export function createGeminiStartupSmokeTest({ expiresAt, generate, logger = console, now = Date.now } = {}) {
  let started = false;

  return async function runGeminiStartupSmokeTest() {
    if (started) return false;
    started = true;

    if (typeof generate !== "function" || !parseExpiry(expiresAt, now())) return false;

    try {
      // Discard the generated text and all response metadata; never log either.
      await generate(PROMPT);
      logger.log(`${PREFIX} success status=200`);
    } catch (error) {
      const status = safeStatus(error?.status);
      const providerCode = safeProviderCode(error?.providerCode);
      logger.log(`${PREFIX} failure status=${status ?? "unknown"} provider_code=${providerCode ?? "none"}`);
    }
    return true;
  };
}
