import { canonical, isRecord } from "./metricool-buffer-intent-payload.js";
import { replayIntentEvent } from "./metricool-buffer-intent-history-events.js";
import { invalid, validTimestamp, eventIs } from "./metricool-buffer-intent-history-common.js";
const storedValueMatches = (actual, expected) => expected === undefined
  ? actual === undefined
  : canonical(actual) === canonical(expected);

export function validateIntentHistory(intent) {
  if (!Array.isArray(intent.history) || intent.history.length === 0 ||
      !validTimestamp(intent.createdAt) || !validTimestamp(intent.updatedAt)) invalid();
  const context = {
    state: "metricool_pending",
    fallbackConsent: null,
    fallbackAttempt: null,
    metricoolEvidenceRef: undefined,
    bufferEvidenceRef: undefined,
    bufferPostId: undefined,
    pause: undefined,
    reconciliation: undefined,
    activeAttempt: null,
    usedAttemptIds: new Set(),
    attemptSequence: 0
  };
  for (let index = 0; index < intent.history.length; index += 1) {
    const event = intent.history[index];
    if (!isRecord(event) || !validTimestamp(event.at)) invalid();
    if (index === 0) {
      if (!eventIs(event, "created", ["payloadHash"]) || event.at !== intent.createdAt ||
          event.payloadHash !== intent.payloadHash) invalid();
    } else {
      replayIntentEvent(event, intent, context);
    }
  }
  if (intent.state !== context.state || !storedValueMatches(intent.fallbackConsent, context.fallbackConsent) ||
      !storedValueMatches(intent.fallbackAttempt, context.fallbackAttempt)) invalid();
  for (const [key, expected] of Object.entries({
    metricoolEvidenceRef: context.metricoolEvidenceRef,
    bufferEvidenceRef: context.bufferEvidenceRef,
    bufferPostId: context.bufferPostId,
    pause: context.pause,
    reconciliation: context.reconciliation
  })) {
    if (expected === undefined ? Object.hasOwn(intent, key) :
        !Object.hasOwn(intent, key) || !storedValueMatches(intent[key], expected)) invalid();
  }
}
