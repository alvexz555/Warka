import { isRecord } from "./metricool-buffer-intent-payload.js";

const KNOWN_PROVIDERS = new Set(["metricool", "buffer"]);
const SAFE_ACTIVITY = new Set(["scheduled", "queued", "accepted", "published"]);
const EXACT_KEYS = (value, keys) => isRecord(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));

function unresolved(status, reason, extra = {}) {
  return Object.freeze({ status, reason, noPublicationVerified: false, canPermitFallback: false, ...extra });
}

/**
 * Conservatively inspect a read-only provider result. This is deliberately an
 * advisory operation: no result from a listing can authorize fallback. Current
 * Metricool/Buffer listing APIs do not expose the local attempt id or a complete
 * cross-status history, so absence is never proof, even after all pages load.
 */
export function assessReadOnlyReconciliation({ provider, intent, attemptId, response } = {}) {
  if (!KNOWN_PROVIDERS.has(provider) || !isRecord(intent) || !isRecord(intent.bufferPayload) ||
      typeof intent.payloadHash !== "string") {
    return unresolved("invalid_input", "provider, intent, payload hash and attempt identity are required");
  }
  if (typeof attemptId !== "string" || !attemptId || intent.pause?.attemptId !== attemptId) {
    return unresolved("attempt_identity_unavailable", "the local attempt id is missing or is not persisted for this provider pause");
  }
  if (!isRecord(response) || response.ok !== true || response.provider !== provider) {
    return unresolved("query_failed", "provider read failed, timed out, or returned a mismatched identity");
  }
  if (response.truncated !== false || response.complete !== true || !Array.isArray(response.pages) || response.pages.length === 0) {
    return unresolved("incomplete", "partial, truncated, empty, or unproven pagination cannot establish a result");
  }

  const cursors = new Set();
  const records = [];
  for (let index = 0; index < response.pages.length; index += 1) {
    const page = response.pages[index];
    if (!EXACT_KEYS(page, ["items", "hasNextPage", "endCursor"]) || !Array.isArray(page.items) ||
        typeof page.hasNextPage !== "boolean" || (index < response.pages.length - 1 && page.hasNextPage !== true) ||
        (index === response.pages.length - 1 && page.hasNextPage !== false)) {
      return unresolved("incomplete", "page chain is missing, inconsistent, or truncated");
    }
    if (index < response.pages.length - 1) {
      if (typeof page.endCursor !== "string" || !page.endCursor || cursors.has(page.endCursor)) {
        return unresolved("incomplete", "pagination cursor is missing or repeated");
      }
      cursors.add(page.endCursor);
    }
    for (const item of page.items) {
      // A listing item without stable provider/channel/status identity is not
      // silently ignored: doing so could make an incomplete result look empty.
      if (!EXACT_KEYS(item, ["providerPostId", "attemptId", "organizationId", "channelId", "status", "payloadHash"]) ||
          typeof item.providerPostId !== "string" || !item.providerPostId ||
          typeof item.attemptId !== "string" || !item.attemptId ||
          typeof item.organizationId !== "string" || !item.organizationId ||
          typeof item.channelId !== "string" || !item.channelId ||
          typeof item.status !== "string" || !item.status ||
          typeof item.payloadHash !== "string" || !/^[a-f0-9]{64}$/.test(item.payloadHash)) {
        return unresolved("incomplete", "provider row lacks required attempt, channel, status, or content identity");
      }
      records.push(item);
    }
  }

  const target = intent.bufferPayload;
  const correlated = records.filter(item => item.attemptId === attemptId &&
    item.payloadHash === intent.payloadHash &&
    item.organizationId === target.organizationId && item.channelId === target.channelId);
  if (correlated.length > 1) {
    return unresolved("ambiguous", "multiple provider records correlate to one local attempt", { candidateCount: correlated.length });
  }
  if (correlated.length === 1) {
    const item = correlated[0];
    if (SAFE_ACTIVITY.has(item.status)) {
      return unresolved("provider_activity_found", "correlated provider activity blocks fallback", {
        candidateCount: 1, providerPostId: item.providerPostId, observedStatus: item.status
      });
    }
    // Even an apparent rejection is not accepted as proof from a posts listing:
    // the supported APIs do not document attempt-correlated rejection history.
    return unresolved("status_unverified", "status is not an authoritative, documented attempt outcome", {
      candidateCount: 1, observedStatus: item.status
    });
  }
  return unresolved("absence_unproven", "no matching row is not proof of non-publication; listings may omit sent posts and do not carry this attempt id", {
    scannedRows: records.length
  });
}
