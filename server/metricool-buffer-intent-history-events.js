import { invalid } from "./metricool-buffer-intent-history-common.js";
import { replayDeliveryEvent } from "./metricool-buffer-intent-history-delivery.js";
import { replayConsentEvent } from "./metricool-buffer-intent-history-consent.js";

export function replayIntentEvent(event, intent, context) {
  if (replayDeliveryEvent(event, context) || replayConsentEvent(event, intent, context)) return;
  invalid();
}
