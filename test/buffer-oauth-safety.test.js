import test from "node:test";
import assert from "node:assert/strict";
import { createBufferIntegration } from "../server/buffer.js";
import { registerBufferRoutes } from "../server/buffer-routes.js";

const NOW = Date.parse("2026-12-10T10:00:00.000Z");
const env = {
  BUFFER_CLIENT_ID: "client-test",
  BUFFER_CLIENT_SECRET: "client-secret-test",
  BUFFER_REDIRECT_URI: "https://warka.example/api/buffer/callback",
  WARKA_ENCRYPTION_KEY: "a-test-encryption-key-that-is-at-least-32-bytes-long"
};

function memoryStore() {
  let state = { version: 1, tokens: null, pending: null };
  let queue = Promise.resolve();
  return {
    read: async () => structuredClone(state),
    update: async mutator => {
      const operation = queue.then(async () => {
        const next = structuredClone(state);
        await mutator(next);
        state = next;
        return structuredClone(state);
      });
      queue = operation.catch(() => {});
      return operation;
    }
  };
}

function routesFor(frontendOrigin) {
  const routes = new Map();
  const app = {
    get: (path, ...handlers) => routes.set(`GET ${path}`, handlers),
    post: (path, ...handlers) => routes.set(`POST ${path}`, handlers)
  };
  registerBufferRoutes({
    app, requireAdmin: (_req, _res, next) => next(), frontendOrigin,
    buffer: { startAuthorization() {}, finishAuthorization() {}, status() {}, channels() {}, scheduledPosts() {}, createPost() {} }
  });
  return routes;
}

function response() {
  return {
    statusCode: 200, headers: {},
    set(name, value) { this.headers[name.toLowerCase()] = value; return this; },
    status(value) { this.statusCode = value; return this; },
    type(value) { this.contentType = value; return this; },
    send(value) { this.body = value; return this; },
    redirect(status, value) { this.statusCode = status; this.location = value; return this; },
    json(value) { this.body = value; return this; }
  };
}

test("wrong OAuth state preserves the active attempt; expired matching state is consumed", async () => {
  const store = memoryStore();
  let now = NOW;
  let networkCalls = 0;
  const integration = createBufferIntegration({
    env, storeFactory: async () => store, clock: () => now,
    fetchImpl: async () => { networkCalls++; throw new Error("network must not be used"); }
  });
  const { url } = await integration.startAuthorization();
  const state = new URL(url).searchParams.get("state");

  await assert.rejects(
    integration.finishAuthorization({ code: "untrusted-code", state: `${state}tampered` }),
    { name: "BufferInvalidStateError" }
  );
  assert.equal((await store.read()).pending.state, state);

  now += 10 * 60_000 + 1;
  await assert.rejects(
    integration.finishAuthorization({ code: "late-code", state }),
    { name: "BufferInvalidStateError" }
  );
  assert.equal((await store.read()).pending, null);
  assert.equal(networkCalls, 0);
});

test("callback return preserves a same-origin frontend path and rejects cross-origin targets", async () => {
  const old = process.env.WARKA_FRONTEND_URL;
  try {
    for (const [value, expected] of [["https://warka.example/Warka", true], ["https://attacker.example/Warka", false], ["http://warka.example/Warka", false], ["https://warka.example/Warka?redirect=https://attacker.example", false]]) {
      process.env.WARKA_FRONTEND_URL = value;
      const handler = routesFor("https://warka.example").get("GET /api/buffer/callback/result/success")[0];
      const page = response();
      await handler({}, page);
      if (expected) assert.match(page.body, /href="https:\/\/warka\.example\/Warka"/);
      else assert.doesNotMatch(page.body, /<a\s/i);
    }
  } finally {
    if (old === undefined) delete process.env.WARKA_FRONTEND_URL; else process.env.WARKA_FRONTEND_URL = old;
  }
});

test("callback result links back only to a configured HTTPS interface origin", async () => {
  const routes = routesFor("https://warka.example");
  const handler = routes.get("GET /api/buffer/callback/result/failed")[0];
  const page = response();
  await handler({}, page);
  assert.match(page.body, /href="https:\/\/warka\.example\/"/);
  assert.match(page.body, /Voltar à interface Warka/);
  assert.doesNotMatch(page.body, /close this window|fechar esta janela/i);

  const unconfigured = routesFor(undefined).get("GET /api/buffer/callback/result/failed")[0];
  const fallback = response();
  await unconfigured({}, fallback);
  assert.doesNotMatch(fallback.body, /<a\s/i);
  assert.match(fallback.body, /não está configurado/i);

  const unsafe = routesFor("https://attacker.example/path").get("GET /api/buffer/callback/result/failed")[0];
  const rejected = response();
  await unsafe({}, rejected);
  assert.doesNotMatch(rejected.body, /attacker\.example/);
  assert.doesNotMatch(rejected.body, /<a\s/i);
});
