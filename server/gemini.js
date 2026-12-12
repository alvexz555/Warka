const DEFAULT_MODEL = "gemini-3.8-flash";
const INTERACTIONS_URL = "https://generativelanguage.googleapis.com/v1beta/interactions";
const MODELS_URL = "https://generativelanguage.googleapis.com/v1beta/models";
const VERIFY_CACHE_MS = 5 * 60_000;
const MAX_UNAVAILABLE_RETRIES = 1;
const RETRY_DELAY_MS = 1_000;
const PROVIDER_STATUS_ALLOWLIST = new Set([
  "INVALID_ARGUMENT", "UNAUTHENTICATED", "PERMISSION_DENIED", "NOT_FOUND",
  "RESOURCE_EXHAUSTED", "FAILED_PRECONDITION", "ABORTED", "OUT_OF_RANGE",
  "UNIMPLEMENTED", "INTERNAL", "UNAVAILABLE", "DATA_LOSS",
  "CANCELLED", "UNKNOWN", "DEADLINE_EXCEEDED"
]);

export class GeminiServiceError extends Error {
  constructor(message, status = null, providerCode = null) {
    super(message);
    this.name = "GeminiServiceError";
    this.status = status;
    this.providerCode = typeof providerCode === "string" && PROVIDER_STATUS_ALLOWLIST.has(providerCode)
      ? providerCode
      : null;
  }
}

const PROVIDER_CODE_ALLOWLIST = new Map([
  // Interactions API uses lower-case machine codes; normalize only documented values.
  ["service_unavailable", "UNAVAILABLE"]
]);

function safeProviderCode(payload) {
  const code = payload?.error?.code;
  if (typeof code === "string" && PROVIDER_CODE_ALLOWLIST.has(code)) {
    return PROVIDER_CODE_ALLOWLIST.get(code);
  }

  const status = payload?.error?.status;
  return typeof status === "string" && PROVIDER_STATUS_ALLOWLIST.has(status) ? status : null;
}

export function extractGeminiText(payload) {
  if (typeof payload?.output_text === "string" && payload.output_text.trim()) {
    return payload.output_text.trim();
  }
  const parts = Array.isArray(payload?.steps)
    ? payload.steps
      .filter(step => step?.type === "model_output")
      .flatMap(step => Array.isArray(step?.content) ? step.content : [])
    : [];
  return parts
    .filter(part => part?.type === "text" && typeof part.text === "string")
    .map(part => part.text)
    .join("\n")
    .trim();
}

export function createGeminiService({
  apiKey = process.env.GEMINI_API_KEY || "",
  model = process.env.GEMINI_MODEL || DEFAULT_MODEL,
  fetchImpl = globalThis.fetch,
  timeoutMs = 45_000,
  sleepImpl = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds)),
  clock = () => Date.now()
} = {}) {
  function status() {
    return {
      provider: "google-gemini",
      configured: Boolean(apiKey),
      model
    };
  }

  // Verificação real sem gerar texto: consulta o modelo na API com a chave.
  // "Configurado" (chave presente) não é "conectado" — só verified=true
  // depois desta chamada responder OK. Cache curto evita bater na API a
  // cada abertura de página.
  let verifyCache = null;
  async function verify() {
    if (!apiKey) return { ...status(), verified: false };
    if (verifyCache && clock() - verifyCache.at < VERIFY_CACHE_MS) return verifyCache.result;
    const modelId = String(model).replace(/^models\//, "");
    let result;
    try {
      if (typeof fetchImpl !== "function") throw new Error("fetch unavailable");
      const response = await fetchImpl(`${MODELS_URL}/${encodeURIComponent(modelId)}`, {
        method: "GET",
        headers: { "x-goog-api-key": apiKey },
        signal: AbortSignal.timeout(Math.min(timeoutMs, 15_000))
      });
      if (response.ok) {
        result = { ...status(), verified: true };
      } else {
        const messages = {
          400: "A Gemini API recusou a verificação. Revise o modelo configurado.",
          401: "A autenticação da Gemini API foi recusada. Revise a chave no backend.",
          403: "O backend não tem acesso à Gemini API. Revise as permissões da chave.",
          404: "O modelo configurado não foi encontrado na Gemini API. Revise GEMINI_MODEL.",
          429: "O limite de solicitações da Gemini API foi atingido. Tente novamente mais tarde."
        };
        result = { ...status(), verified: false,
          error: messages[response.status] || `A verificação do Gemini falhou (HTTP ${response.status}).` };
      }
    } catch (error) {
      result = { ...status(), verified: false,
        error: error?.name === "TimeoutError" || error?.name === "AbortError"
          ? "A verificação do Gemini excedeu o tempo limite."
          : "Não foi possível alcançar a API do Gemini para verificar." };
    }
    verifyCache = { at: clock(), result };
    return result;
  }

  async function generate(prompt, retryCount = 0) {
    if (!apiKey) {
      throw new GeminiServiceError("Gemini não configurado. Adicione GEMINI_API_KEY nas variáveis de ambiente do backend.", 503);
    }
    if (typeof fetchImpl !== "function") {
      throw new GeminiServiceError("O ambiente do backend não oferece suporte a requisições HTTP.", 500);
    }

    let response;
    try {
      response = await fetchImpl(INTERACTIONS_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey
        },
        body: JSON.stringify({
          model,
          input: prompt,
          // Warka Core will own durable context; do not retain prompts in Gemini for this adapter.
          store: false
        }),
        signal: AbortSignal.timeout(timeoutMs)
      });
    } catch (error) {
      if (error?.name === "TimeoutError" || error?.name === "AbortError") {
        throw new GeminiServiceError("A solicitação ao Gemini excedeu o tempo limite.", 504);
      }
      throw new GeminiServiceError("Não foi possível alcançar a API do Gemini.", 502);
    }

    let payload = null;
    try {
      payload = await response.json();
    } catch {
      // Keep the HTTP status even when the provider returns non-JSON, without exposing its body.
      if (!response.ok) {
        throw new GeminiServiceError(
          "A Gemini API está indisponível no momento. Tente novamente mais tarde.",
          response.status
        );
      }
      throw new GeminiServiceError("O Gemini retornou uma resposta inválida.", 502);
    }

    if (!response.ok) {
      // Provider error bodies are untrusted and can echo request data. Never pass them
      // to the browser or logs (which also keeps credentials/prompts out of diagnostics).
      const providerCode = safeProviderCode(payload);
      if (
        response.status === 503
        && providerCode === "UNAVAILABLE"
        && retryCount < MAX_UNAVAILABLE_RETRIES
      ) {
        // Google recommends exponential backoff for explicit 503/UNAVAILABLE responses.
        // Retry once only; network failures/timeouts remain non-retriable because the
        // provider may have completed the POST before the connection failed.
        await sleepImpl(RETRY_DELAY_MS);
        return generate(prompt, retryCount + 1);
      }

      const messages = {
        400: "A Gemini API recusou a solicitação. Revise o prompt e o modelo configurado.",
        401: "A autenticação da Gemini API foi recusada. Revise a configuração do backend.",
        403: "O backend não tem acesso à Gemini API. Revise as permissões da configuração.",
        404: "O modelo configurado não foi encontrado na Gemini API. Revise GEMINI_MODEL.",
        429: "O limite de solicitações da Gemini API foi atingido. Tente novamente mais tarde."
      };
      const message = messages[response.status]
        || (response.status >= 500
          ? "A Gemini API está indisponível no momento. Tente novamente mais tarde."
          : `A Gemini API recusou a solicitação (HTTP ${response.status}).`);
      throw new GeminiServiceError(message, response.status, safeProviderCode(payload));
    }

    const text = extractGeminiText(payload);
    if (!text) {
      throw new GeminiServiceError("O Gemini concluiu a solicitação, mas não retornou texto utilizável.", 502);
    }

    return { text, model, interactionId: payload.id || null };
  }

  return { status, verify, generate };
}
