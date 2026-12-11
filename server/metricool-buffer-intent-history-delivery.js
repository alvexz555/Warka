import { invalid, eventIs, reference } from "./metricool-buffer-intent-history-common.js";

export function replayDeliveryEvent(event, context) {
  if (event.type === "metricool_published") {
    if (!eventIs(event, "metricool_published", []) || context.state !== "metricool_pending") invalid();
    context.state = "metricool_published";
  } else if (event.type === "metricool_rejected_before_send") {
    if (!eventIs(event, "metricool_rejected_before_send", ["evidenceRef"]) ||
        context.state !== "metricool_pending" || !reference(event.evidenceRef)) invalid();
    context.metricoolEvidenceRef = event.evidenceRef;
    context.state = "metricool_rejected_before_send";
  } else if (event.type === "metricool_ambiguous") {
    if (!eventIs(event, "metricool_ambiguous", ["outcome"]) || context.state !== "metricool_pending" ||
        !["timeout", "network_error", "ambiguous"].includes(event.outcome)) invalid();
    context.pause = { provider: "metricool", outcome: event.outcome, at: event.at };
    context.state = "reconciliation_required";
  } else if (event.type === "buffer_accepted") {
    if (!eventIs(event, "buffer_accepted", ["attemptId", "providerPostId"]) ||
        context.state !== "buffer_submission_claimed" || event.attemptId !== context.activeAttempt ||
        !reference(event.providerPostId)) invalid();
    context.bufferPostId = event.providerPostId;
    context.activeAttempt = null;
    context.state = "buffer_accepted";
  } else if (event.type === "buffer_rejected_before_send") {
    if (!eventIs(event, "buffer_rejected_before_send", ["attemptId", "evidenceRef"]) ||
        context.state !== "buffer_submission_claimed" || event.attemptId !== context.activeAttempt ||
        !reference(event.evidenceRef)) invalid();
    context.bufferEvidenceRef = event.evidenceRef;
    context.activeAttempt = null;
    context.state = "buffer_rejected_before_send";
  } else if (event.type === "buffer_ambiguous") {
    if (!eventIs(event, "buffer_ambiguous", ["attemptId", "outcome"]) ||
        context.state !== "buffer_submission_claimed" || event.attemptId !== context.activeAttempt ||
        !["timeout", "network_error", "ambiguous"].includes(event.outcome)) invalid();
    context.pause = { provider: "buffer", outcome: event.outcome, attemptId: event.attemptId, at: event.at };
    context.activeAttempt = null;
    context.state = "reconciliation_required";
  } else {
    return false;
  }
  return true;
}
