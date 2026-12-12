import test from "node:test";
import assert from "node:assert/strict";
import { registerGeminiRoutes } from "../server/gemini-routes.js";

function buildRoutes({ gemini, authorized = true, contextProvider = null }) {
  const routes = new Map();
  const app = {
    get: (path, ...handlers) => routes.set(`GET ${path}`, handlers),
    post: (path, ...handlers) => routes.set(`POST ${path}`, handlers)
  };
  registerGeminiRoutes({
    app,
    requireAdmin: (_req, res, next) => authorized ? next() : res.status(401).json({ error: "Não autorizado." }),
    gemini,
    contextProvider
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
  const routes = buildRoutes({ gemini: {
    status: () => ({ provider: "google-gemini", configured: false, model: "gemini-3.8-flash" }),
    verify: async () => ({ provider: "google-gemini", configured: false, verified: false, model: "gemini-3.8-flash" })
  } });
  const res = await invoke(routes, "GET", "/api/gemini/status");
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { ok: false, provider: "google-gemini", configured: false, verified: false, model: "gemini-3.8-flash" });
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

test("generation injeta o contexto real da operação no prompt", async () => {
  let received = "";
  const routes = buildRoutes({
    gemini: { status() {}, async generate(prompt) { received = prompt; return { text: "ok" }; } },
    contextProvider: async () => "Fila do Buffer: 10 publicação(ões) agendada(s)."
  });
  const res = await invoke(routes, "POST", "/api/gemini/generate",
    { body: { prompt: "Que dias temos postagens no Buffer?" } });
  assert.equal(res.statusCode, 200);
  assert.match(received, /DADOS REAIS DA OPERAÇÃO/);
  assert.match(received, /Fila do Buffer: 10/);
  assert.match(received, /Que dias temos postagens no Buffer\?/);
});

test("falha ao consultar contexto não bloqueia a geração", async () => {
  let received = "";
  const routes = buildRoutes({
    gemini: { status() {}, async generate(prompt) { received = prompt; return { text: "ok" }; } },
    contextProvider: async () => { throw new Error("buffer fora"); }
  });
  const res = await invoke(routes, "POST", "/api/gemini/generate", { body: { prompt: "oi" } });
  assert.equal(res.statusCode, 200);
  assert.match(received, /Não foi possível consultar os dados da operação agora/);
});
