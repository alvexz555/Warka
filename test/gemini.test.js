import test from "node:test";
import assert from "node:assert/strict";
import { createGeminiService, extractGeminiText } from "../server/gemini.js";

test("extracts output_text from an Interactions API response", () => {
  assert.equal(extractGeminiText({ output_text: " Warka online " }), "Warka online");
});

test("extracts official model_output text steps and ignores non-model steps", () => {
  const payload = {
    steps: [
      { type: "user_input", content: [{ type: "text", text: "input must not be returned" }] },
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

test("surfaces only allow-listed provider error codes without leaking body details", async () => {
  const service = createGeminiService({
    apiKey: "secret-key",
    fetchImpl: async () => ({
      ok: false,
      status: 503,
      async json() {
        return { error: { status: "UNAVAILABLE", message: "private prompt text secret-key" } };
      }
    })
  });
  await assert.rejects(service.generate("private prompt text"), error => {
    assert.equal(error.status, 503);
    assert.equal(error.providerCode, "UNAVAILABLE");
    assert.match(error.message, /indisponível/i);
    assert.doesNotMatch(error.message, /private prompt text|secret-key/);
    return true;
  });
});

test("retries one explicit 503 UNAVAILABLE response and then returns generated text", async () => {
  let calls = 0;
  const delays = [];
  const service = createGeminiService({
    apiKey: "secret-key",
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1) {
        return {
          ok: false,
          status: 503,
          async json() { return { error: { status: "UNAVAILABLE" } }; }
        };
      }
      return {
        ok: true,
        async json() { return { output_text: "Resposta recuperada" }; }
      };
    },
    sleepImpl: async milliseconds => delays.push(milliseconds)
  });

  const result = await service.generate("prompt privado");
  assert.equal(result.text, "Resposta recuperada");
  assert.equal(calls, 2);
  assert.deepEqual(delays, [1_000]);
});

test("retries one official Interactions service_unavailable code", async () => {
  let calls = 0;
  const delays = [];
  const service = createGeminiService({
    apiKey: "secret-key",
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1) {
        return {
          ok: false,
          status: 503,
          async json() {
            return { error: { code: "service_unavailable", message: "private provider detail" } };
          }
        };
      }
      return {
        ok: true,
        async json() { return { output_text: "Resposta recuperada" }; }
      };
    },
    sleepImpl: async milliseconds => delays.push(milliseconds)
  });

  const result = await service.generate("prompt privado");
  assert.equal(result.text, "Resposta recuperada");
  assert.equal(calls, 2);
  assert.deepEqual(delays, [1_000]);
});

test("does not retry a 503 with missing or unrecognized provider status", async () => {
  for (const error of [{}, { code: "temporary_outage" }, { status: "UNRECOGNIZED" }]) {
    let calls = 0;
    const service = createGeminiService({
      apiKey: "secret-key",
      fetchImpl: async () => {
        calls += 1;
        return {
          ok: false,
          status: 503,
          async json() { return { error }; }
        };
      },
      sleepImpl: async () => assert.fail("ambiguous provider status must not be retried")
    });

    await assert.rejects(service.generate("private prompt"), error => {
      assert.equal(error.status, 503);
      return true;
    });
    assert.equal(calls, 1);
  }
});

test("does not retry UNAVAILABLE provider status unless HTTP status is exactly 503", async () => {
  let calls = 0;
  const service = createGeminiService({
    apiKey: "secret-key",
    fetchImpl: async () => {
      calls += 1;
      return {
        ok: false,
        status: 502,
        async json() { return { error: { status: "UNAVAILABLE" } }; }
      };
    },
    sleepImpl: async () => assert.fail("non-503 HTTP status must not be retried")
  });

  await assert.rejects(service.generate("private prompt"), error => {
    assert.equal(error.status, 502);
    assert.equal(error.providerCode, "UNAVAILABLE");
    return true;
  });
  assert.equal(calls, 1);
});

test("caps repeated 503 UNAVAILABLE responses at one retry", async () => {
  let calls = 0;
  const delays = [];
  const service = createGeminiService({
    apiKey: "secret-key",
    fetchImpl: async () => {
      calls += 1;
      return {
        ok: false,
        status: 503,
        async json() { return { error: { status: "UNAVAILABLE", message: "private" } }; }
      };
    },
    sleepImpl: async milliseconds => delays.push(milliseconds)
  });

  await assert.rejects(service.generate("prompt privado"), error => {
    assert.equal(error.status, 503);
    assert.equal(error.providerCode, "UNAVAILABLE");
    assert.doesNotMatch(error.message, /private/);
    return true;
  });
  assert.equal(calls, 2);
  assert.deepEqual(delays, [1_000]);
});

test("does not retry ambiguous network failures", async () => {
  let calls = 0;
  const service = createGeminiService({
    apiKey: "secret-key",
    fetchImpl: async () => {
      calls += 1;
      throw new Error("private prompt secret-key");
    },
    sleepImpl: async () => assert.fail("network failures must not be retried")
  });

  await assert.rejects(service.generate("private prompt"), error => {
    assert.equal(error.status, 502);
    assert.doesNotMatch(error.message, /private prompt|secret-key/);
    return true;
  });
  assert.equal(calls, 1);
});

test("discards unknown provider error codes", async () => {
  const service = createGeminiService({
    apiKey: "secret-key",
    fetchImpl: async () => ({
      ok: false,
      status: 503,
      async json() {
        return { error: { status: "UNRECOGNIZED_SECRET_CODE", message: "private provider detail" } };
      }
    })
  });
  await assert.rejects(service.generate("teste"), error => {
    assert.equal(error.status, 503);
    assert.equal(error.providerCode, null);
    assert.doesNotMatch(error.message, /UNRECOGNIZED_SECRET_CODE|private provider detail/);
    return true;
  });
});

test("preserves HTTP status for a non-JSON provider error without reading its body into diagnostics", async () => {
  const service = createGeminiService({
    apiKey: "secret-key",
    fetchImpl: async () => ({
      ok: false,
      status: 503,
      async json() { throw new Error("private response body secret-key"); }
    })
  });
  await assert.rejects(service.generate("private prompt"), error => {
    assert.equal(error.status, 503);
    assert.equal(error.providerCode, null);
    assert.match(error.message, /indisponível/i);
    assert.doesNotMatch(error.message, /private response body|secret-key|private prompt/);
    return true;
  });
});

test("verify confirma chave e modelo na API sem gerar texto, com cache", async () => {
  let calls = 0;
  const service = createGeminiService({
    apiKey: "secret-key",
    model: "gemini-3.5-flash-lite",
    fetchImpl: async (url, options) => {
      calls++;
      assert.equal(url, "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite");
      assert.equal(options.method, "GET");
      assert.equal(options.headers["x-goog-api-key"], "secret-key");
      return { ok: true, async json() { return { name: "models/gemini-3.5-flash-lite" }; } };
    }
  });
  const first = await service.verify();
  assert.equal(first.configured, true);
  assert.equal(first.verified, true);
  const second = await service.verify();
  assert.equal(second.verified, true);
  assert.equal(calls, 1);
});

test("verify não afirma conexão quando a API recusa a chave", async () => {
  const service = createGeminiService({
    apiKey: "secret-key",
    model: "modelo-x",
    fetchImpl: async () => ({ ok: false, status: 403, async json() { return { error: { message: "secret-key detail" } }; } })
  });
  const result = await service.verify();
  assert.equal(result.configured, true);
  assert.equal(result.verified, false);
  assert.match(result.error, /não tem acesso/);
  assert.doesNotMatch(JSON.stringify(result), /secret-key/);
});
