import { fail } from "./metricool-buffer-intent-errors.js";
import { snapshot } from "./metricool-buffer-intent-validation.js";

// This callback is a trusted, server-wired adapter, never request data. It must
// independently query/authenticate the provider for this exact intent. No such
// adapter is currently wired by the application, so provider facts fail closed.
export async function requireVerifiedProviderOutcome(verifyProviderOutcome, { provider, intent, resolution, attemptId, claimedProviderPostId }) {
  if (typeof verifyProviderOutcome !== "function") {
    fail("provider_verification_unavailable", "Não há verificador confiável do provedor; o resultado permanece bloqueado.");
  }
  let verified = false;
  try {
    verified = await verifyProviderOutcome({
      provider,
      intent: snapshot(intent),
      resolution,
      ...(attemptId ? { attemptId } : {}),
      ...(claimedProviderPostId ? { claimedProviderPostId } : {})
    });
  } catch {
    fail("provider_verification_failed", "A verificação independente do provedor falhou; o resultado permanece bloqueado.");
  }
  if (verified !== true) {
    fail("provider_verification_failed", "O verificador confiável não confirmou o resultado do provedor.");
  }
}
