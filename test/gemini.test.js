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


test("performs only declared Metricool read tools and returns a final answer", async () => {
  const requests = [];
  let executed = 0;
  const metricoolTools = {
    declarations: [{ type: "function", name: "metricool_get_brands", parameters: { type: "object", properties: {} } }],
    async execute(name, args) { executed++; assert.equal(name, "metricool_get_brands"); assert.deepEqual(args, {}); return { brands: [{ id: "42", name: "A.rise" }] }; }
  };
  const service = createGeminiService({
    apiKey: "secret-key",
    fetchImpl: async (_url, options) => {
      const body = JSON.parse(options.body);
      requests.push(body);
      if (requests.length === 1) return { ok: true, async json() { return { id: "i1", steps: [{ type: "function_call", id: "c1", name: "metricool_get_brands", arguments: {} }] }; } };
      return { ok: true, async json() { return { id: "i2", output_text: "Encontrei a marca A.rise." }; } };
    }
  });
  const result = await service.generate("Liste minhas marcas", { metricoolTools });
  assert.equal(result.text, "Encontrei a marca A.rise.");
  assert.equal(executed, 1);
  assert.deepEqual(requests[0].tools, metricoolTools.declarations);
  assert.equal(requests[0].store, false);
  assert.match(requests[0].system_instruction, /não confiável/i);
  assert.deepEqual(requests[1].input.at(-1), {
    type: "function_result", name: "metricool_get_brands", call_id: "c1",
    result: [{ type: "text", text: JSON.stringify({ brands: [{ id: "42", name: "A.rise" }] }) }]
  });
  assert.deepEqual(requests[1].tools, requests[0].tools);
  assert.equal(requests[1].system_instruction, requests[0].system_instruction);
});

test("fails closed on unknown calls and caps Gemini tool calls before execution", async () => {
  for (const steps of [
    [{ type: "function_call", id: "c1", name: "publish_post", arguments: {} }],
    ["a", "b", "c"].map((id, index) => ({ type: "function_call", id, name: `read_${index}`, arguments: {} }))
  ]) {
    let executed = 0;
    let requests = 0;
    const metricoolTools = {
      declarations: [{ type: "function", name: "metricool_get_brands" }],
      async execute() { executed++; return {}; }
    };
    const service = createGeminiService({ apiKey: "key", fetchImpl: async () => {
      requests++;
      return { ok: true, async json() { return { steps }; } };
    } });
    await assert.rejects(service.generate("consulta", { metricoolTools }), error => error.name === "GeminiToolExecutionError");
    assert.equal(executed, 0);
    assert.equal(requests, 1);
  }
});

test("does not let failed tool execution become a normal model answer", async () => {
  let requests = 0;
  const service = createGeminiService({ apiKey: "key", fetchImpl: async () => {
    requests++;
    return { ok: true, async json() { return { steps: [{ type: "function_call", id: "c1", name: "metricool_get_brands", arguments: {} }] }; } };
  } });
  await assert.rejects(service.generate("consulta", {
    metricoolTools: { declarations: [{ name: "metricool_get_brands" }], async execute() { throw new Error("secret echoed upstream"); } }
  }), error => error.name === "GeminiToolExecutionError" && /consulta Metricool falhou/.test(error.message) && !/secret/.test(error.message));
  assert.equal(requests, 1);
});
