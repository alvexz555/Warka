import test from "node:test";
import assert from "node:assert/strict";
import { createGeminiService, extractGeminiText } from "../server/gemini.js";

test("extracts output_text from an Interactions API response", () => {
  assert.equal(extractGeminiText({ output_text: "  Warka online  " }), "Warka online");
});

test("extracts text from interaction steps when output_text is absent", () => {
  const payload = {
    steps: [
      { type: "model_output", content: [{ type: "text", text: "Primeira parte." }] },
      { type: "model_output", content: [{ type: "text", text: "Segunda parte." }] }
    ]
  };
  assert.equal(extractGeminiText(payload), "Primeira parte.\nSegunda parte.");
});

test("reports configuration without exposing the API key", () => {
  const service = createGeminiService({ apiKey: "secret-key", model: "test-model" });
  assert.deepEqual(service.status(), {
    provider: "google-gemini",
    configured: true,
    model: "test-model"
  });
  assert.equal(JSON.stringify(service.status()).includes("secret-key"), false);
});

test("sends a stateless request with the API key only in the server-side header", async () => {
  let request;
  const service = createGeminiService({
    apiKey: "secret-key",
    model: "test-model",
    fetchImpl: async (url, options) => {
      request = { url, options };
      return {
        ok: true,
        async json() {
          return { id: "interaction-123", output_text: "Resposta do Gemini" };
        }
      };
    }
  });

  const result = await service.generate("Analise este conteúdo.");
  assert.equal(result.text, "Resposta do Gemini");
  assert.equal(result.model, "test-model");
  assert.equal(result.interactionId, "interaction-123");
  assert.equal(request.url, "https://generativelanguage.googleapis.com/v1beta/interactions");
  assert.equal(request.options.headers["x-goog-api-key"], "secret-key");
  assert.deepEqual(JSON.parse(request.options.body), {
    model: "test-model",
    input: "Analise este conteúdo.",
    store: false
  });
});

test("refuses generation when the API key is not configured", async () => {
  const service = createGeminiService({ apiKey: "" });
  await assert.rejects(service.generate("teste"), /GEMINI_API_KEY/);
});

test("surfaces provider HTTP errors without leaking request credentials", async () => {
  const service = createGeminiService({
    apiKey: "secret-key",
    fetchImpl: async () => ({
      ok: false,
      status: 429,
      async json() {
        return { error: { message: "private provider detail secret-key" } };
      }
    })
  });
  await assert.rejects(service.generate("teste"), error => {
    assert.equal(error.status, 429);
    assert.match(error.message, /limite de solicitações.*atingido/i);
    assert.doesNotMatch(error.message, /private provider detail/i);
    assert.equal(error.message.includes("secret-key"), false);
    return true;
  });
});
