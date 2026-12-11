import { invalid, eventIs, reference, validLocalId } from "./metricool-buffer-intent-history-common.js";

export function replayConsentEvent(event, intent, context) {
  if (event.type === "fallback_consent_granted") {
    if (!eventIs(event, "fallback_consent_granted", ["payloadHash"]) ||
        !["metricool_rejected_before_send", "fallback_needs_consent"].includes(context.state) ||
        event.payloadHash !== intent.payloadHash) invalid();
    context.fallbackConsent = { at: event.at, payloadHash: event.payloadHash, method: "typed_challenge" };
    context.state = "fallback_ready";
  } else if (event.type === "buffer_attempt_claimed") {
    if (!eventIs(event, "buffer_attempt_claimed", ["attemptId", "sequence", "payloadHash"]) ||
        context.state !== "fallback_ready" || !context.fallbackConsent ||
        context.fallbackConsent.payloadHash !== intent.payloadHash || !validLocalId(event.attemptId) ||
        context.usedAttemptIds.has(event.attemptId) || !Number.isSafeInteger(event.sequence) ||
        event.sequence !== context.attemptSequence + 1 || event.payloadHash !== intent.payloadHash) invalid();
    context.attemptSequence = event.sequence;
    context.usedAttemptIds.add(event.attemptId);
    context.activeAttempt = event.attemptId;
    context.fallbackAttempt = { attemptId: event.attemptId, sequence: event.sequence, claimedAt: event.at, payloadHash: event.payloadHash };
    context.state = "buffer_submission_claimed";
  } else if (event.type === "manual_recovery_to_reconciliation") {
    if (!eventIs(event, "manual_recovery_to_reconciliation", ["provider", "fromState"]) ||
        context.state !== event.fromState ||
        !((event.provider === "metricool" && event.fromState === "metricool_pending" && !context.activeAttempt) ||
          (event.provider === "buffer" && event.fromState === "buffer_submission_claimed" &&
            context.activeAttempt && context.fallbackAttempt?.attemptId === context.activeAttempt))) invalid();
    context.pause = {
      provider: event.provider,
      outcome: "manual_recovery_requested",
      ...(event.provider === "buffer" ? { attemptId: context.activeAttempt } : {}),
      at: event.at
    };
    context.activeAttempt = null;
    context.fallbackConsent = null;
    context.state = "reconciliation_required";
  } else if (event.type === "human_reconciliation") {
    if (!eventIs(event, "human_reconciliation", ["resolution", "evidenceRef"]) ||
        !["reconciliation_required", "buffer_rejected_before_send"].includes(context.state) ||
        !["metricool_published", "buffer_accepted", "no_publication_verified"].includes(event.resolution) ||
        !reference(event.evidenceRef)) invalid();
    const provider = context.state === "buffer_rejected_before_send" ? "buffer" : context.pause?.provider;
    if (event.resolution !== "no_publication_verified" &&
        !((provider === "metricool" && event.resolution === "metricool_published") ||
          (provider === "buffer" && event.resolution === "buffer_accepted"))) invalid();
    context.reconciliation = { at: event.at, resolution: event.resolution, evidenceRef: event.evidenceRef, payloadHash: intent.payloadHash };
    if (event.resolution === "metricool_published") context.state = "metricool_published";
    else if (event.resolution === "buffer_accepted") context.state = "buffer_accepted";
    else {
      context.state = "fallback_needs_consent";
      context.fallbackConsent = null;
      context.pause = null;
    }
  } else {
    return false;
  }
  return true;
}
