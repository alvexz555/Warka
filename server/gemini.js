const DEFAULT_MODEL = "gemini-3.8-flash";
const INTERACTIONS_URL = "https://generativelanguage.googleapis.com/v1beta/interactions";

export class GeminiServiceError extends Error {
  constructor(message, status = null) {
    super(message);
    this.name = "GeminiServiceError";
    this.status = status;
  }
}

export function extractGeminiText(payload) {
  if (typeof payload?.output_text === "string" && payload.output_text.trim()) {
    return payload.output_text.trim();
  }
  const parts = Array.isArray(payload?.steps)
    ? payload.steps.flatMap(step => Array.isArray(step?.content) ? step.content : [])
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
  timeoutMs = 45_000
} = {}) {
  function status() {
    return {
      provider: "google-gemini",
      configured: Boolean(apiKey),
      model
    };
  }

  async function generate(prompt) {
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

    let payload;
    try {
      payload = await response.json();
    } catch {
      throw new GeminiServiceError("O Gemini retornou uma resposta inválida.", 502);
    }

    if (!response.ok) {
      const providerMessage = typeof payload?.error?.message === "string"
        ? payload.error.message.slice(0, 500)
        : "A API do Gemini recusou a solicitação.";
      throw new GeminiServiceError(providerMessage, response.status);
    }

    const text = extractGeminiText(payload);
    if (!text) {
      throw new GeminiServiceError("O Gemini concluiu a solicitação, mas não retornou texto utilizável.", 502);
    }

    return { text, model, interactionId: payload.id || null };
  }

  return { status, generate };
}
