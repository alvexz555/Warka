import test from "node:test";
import assert from "node:assert/strict";
import { registerGeminiRoutes } from "../server/gemini-routes.js";

function buildRoutes({ gemini, metricoolTools = null, authorized = true }) {
  const routes = new Map();
  const app = {
    get: (path, ...handlers) => routes.set(`GET ${path}`, handlers),
    post: (path, ...handlers) => routes.set(`POST ${path}`, handlers)
  };
  registerGeminiRoutes({
    app,
    requireAdmin: (_req, res, next) => authorized ? next() : res.status(401).json({ error: "Não autorizado." }),
    gemini,
    metricoolTools
  });
  return routes;
}

function response() {
  return {
    statusCode: 200,
    body: undefined,
    status(value) { this.statusCode = value; return this; },
    json(value) { this.body = value; return this; }
  };
}

async function invoke(routes, method, path, req = {}) {
  const res = response();
  for (const handler of routes.get(`${method} ${path}`)) {
    let nextCalled = false;
    await handler(req, res, () => { nextCalled = true; });
    if (!nextCalled) break;
  }
  return res;
}

test("Gemini status explicitly reports missing backend configuration without revealing secrets", async () => {
  const routes = buildRoutes({ gemini: { status: () => ({ provider: "google-gemini", configured: false, model: "gemini-3.8-flash" }) } });
  const res = await invoke(routes, "GET", "/api/gemini/status");
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { ok: false, provider: "google-gemini", configured: false, model: "gemini-3.8-flash" });
});

test("Gemini routes require the same admin gate as other private integrations", async () => {
  let calls = 0;
  const routes = buildRoutes({ authorized: false, gemini: { status: () => { calls++; }, generate: async () => { calls++; } } });
  assert.equal((await invoke(routes, "GET", "/api/gemini/status")).statusCode, 401);
  assert.equal((await invoke(routes, "POST", "/api/gemini/generate", { body: { prompt: "oi" } })).statusCode, 401);
  assert.equal(calls, 0);
});

test("generation validates prompt type, emptiness and the existing 12,000 character limit", async () => {
  let calls = 0;
  const routes = buildRoutes({ gemini: { status() {}, generate: async () => { calls++; return { text: "ok" }; } } });
  assert.equal((await invoke(routes, "POST", "/api/gemini/generate", { body: { prompt: " " } })).statusCode, 400);
  assert.equal((await invoke(routes, "POST", "/api/gemini/generate", { body: { prompt: 4 } })).statusCode, 400);
  assert.equal((await invoke(routes, "POST", "/api/gemini/generate", { body: { prompt: "x".repeat(12001) } })).statusCode, 413);
  assert.equal(calls, 0);
});

test("generation returns only output text and safe provider errors", async () => {
  const routes = buildRoutes({ gemini: {
    status() {},
    async generate(prompt) { assert.equal(prompt, "Rascunho"); return { text: "Resposta gerada", model: "gemini-3.8-flash" }; }
  } });
  const success = await invoke(routes, "POST", "/api/gemini/generate", { body: { prompt: " Rascunho " } });
  assert.equal(success.statusCode, 200);
  assert.deepEqual(success.body, { ok: true, text: "Resposta gerada", model: "gemini-3.8-flash" });

  const failing = buildRoutes({ gemini: { status() {}, async generate() { throw new Error("do-not-leak-this-secret"); } } });
  const failed = await invoke(failing, "POST", "/api/gemini/generate", { body: { prompt: "teste" } });
  assert.equal(failed.statusCode, 502);
  assert.equal(failed.body.error, "Não foi possível concluir a solicitação ao Gemini.");
  assert.doesNotMatch(JSON.stringify(failed.body), /do-not-leak-this-secret/);
});



test("Metricool tools are opt-in per request and require boolean true", async () => {
  const createCalls = [];
  const generations = [];
  const routes = buildRoutes({
    metricoolTools: { createRequestTools(options) { createCalls.push(options); return { declarations: [], execute: async () => {} }; } },
    gemini: { status() {}, async generate(prompt, options) { generations.push({ prompt, options }); return { text: "ok" }; } }
  });
  for (const value of [undefined, false, 1, "true"]) {
    const body = { prompt: "Escreva" };
    if (value !== undefined) body.useMetricool = value;
    const res = await invoke(routes, "POST", "/api/gemini/generate", { body });
    assert.equal(res.statusCode, 200);
  }
  assert.equal(createCalls.length, 0);
  assert.ok(generations.every(({ options }) => Object.keys(options).length === 0));

  const optedIn = await invoke(routes, "POST", "/api/gemini/generate", { body: { prompt: "Consulte marcas", useMetricool: true } });
  assert.equal(optedIn.statusCode, 200);
  assert.deepEqual(createCalls, [undefined]);
  assert.deepEqual(Object.keys(generations.at(-1).options), ["metricoolTools"]);
});

test("reports Metricool tool failure distinctly without exposing upstream details", async () => {
  const routes = buildRoutes({
    metricoolTools: { createRequestTools() { return { declarations: [], execute: async () => {} }; } },
    gemini: { status() {}, async generate() {
      const error = new Error("A consulta de leitura Metricool falhou ou foi recusada.");
      error.name = "GeminiToolExecutionError";
      error.code = "metricool_tool_failed";
      error.toolName = "get_brands";
      throw error;
    } }
  });
  const res = await invoke(routes, "POST", "/api/gemini/generate", { body: { prompt: "Consulte minhas marcas", useMetricool: true } });
  assert.equal(res.statusCode, 502);
  assert.deepEqual(res.body, {
    ok: false, toolFailed: true, tool: "get_brands", code: "metricool_tool_failed",
    error: "A consulta de leitura Metricool falhou ou foi recusada."
  });
});
