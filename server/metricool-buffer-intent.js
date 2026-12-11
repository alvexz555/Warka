import { BufferFallbackIntentError } from "./metricool-buffer-intent-errors.js";
import { createIntentContext } from "./metricool-buffer-intent-context.js";
import { createIdentityMethods } from "./metricool-buffer-intent-identity-methods.js";
import { createMetricoolMethods } from "./metricool-buffer-intent-metricool-methods.js";
import { createFallbackMethods } from "./metricool-buffer-intent-fallback-methods.js";
import { createRecoveryMethods } from "./metricool-buffer-intent-recovery-methods.js";
import { createBufferMethods } from "./metricool-buffer-intent-buffer-methods.js";
import { createReconciliationMethods } from "./metricool-buffer-intent-reconciliation-methods.js";

export { BufferFallbackIntentError };

export function createMetricoolBufferIntentService({ store, clock = () => new Date() } = {}) {
  if (!store || typeof store.update !== "function" || typeof store.read !== "function") {
    throw new TypeError("Um store durável com read() e update(mutator) transacional é obrigatório.");
  }
  const context = createIntentContext({ store, clock });
  return Object.freeze({
    ...createIdentityMethods({ store, now: context.now }),
    ...createMetricoolMethods(context),
    ...createFallbackMethods({ store, ...context }),
    ...createRecoveryMethods({ store, ...context }),
    ...createBufferMethods(context),
    ...createReconciliationMethods({ store, ...context })
  });
}
