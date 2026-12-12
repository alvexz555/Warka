import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBufferIntegration } from "../server/buffer.js";
import { EncryptedBufferFileStore } from "../server/buffer-store.js";
import { registerBufferRoutes } from "../server/buffer-routes.js";

const NOW = Date.parse("2026-12-10T10:00:00.000Z");
const env = {
  BUFFER_CLIENT_ID: "client-test",
  BUFFER_CLIENT_SECRET: "client-secret-test",
  BUFFER_REDIRECT_URI: "https://warka.example/api/buffer/callback",
  WARKA_ENCRYPTION_KEY: "a-test-encryption-key-that-is-at-least-32-bytes-long"
};

function memoryStore(initial = { version: 1, tokens: null, pending: null }) {
  let state = structuredClone(initial);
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

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function paginatedPosts() {
  let postPage = 0;
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    if (String(url) === "https://api.buffer.com") {
      assert.match(options.headers.Authorization, /^Bearer /);
      const body = JSON.parse(options.body);
      assert.doesNotMatch(body.query, /mutation/i);
      if (body.query.includes("WarkaBufferOrganizations")) {
        return jsonResponse({ data: { account: { organizations: [{ id: "org-1", name: "Primary" }] } } });
      }
      assert.deepEqual(body.variables, { organizationId: "org-1", first: 50, after: postPage ? "cursor-1" : null });
      assert.match(body.query, /status:\s*\[scheduled\]/);
      if (postPage++ === 0) {
        return jsonResponse({ data: { posts: {
          edges: [
            { cursor: "edge-1", node: { id: "p-later", text: "Second", dueAt: "2026-12-12T12:00:00Z", channel: { id: null, name: "Instagram", service: "instagram" } } },
            { cursor: "edge-2", node: { id: "draft-ish", text: "No due date", dueAt: null, channel: { id: null, name: "Instagram", service: "instagram" } } }
          ], pageInfo: { hasNextPage: true, endCursor: "cursor-1" }
        } } });
      }
      return jsonResponse({ data: { posts: {
        edges: [{ cursor: "edge-3", node: { id: "p-sooner", text: "First", dueAt: "2026-12-11T12:00:00Z", channel: { id: null, name: "LinkedIn", service: "linkedin" } } }],
        pageInfo: { hasNextPage: false, endCursor: "cursor-2" }
      } } });
    }
    throw new Error(`unexpected network call to ${url}`);
  };
  return { fetchImpl, calls };
}

test("status never exposes tokens and reports missing server configuration", async () => {
  const integration = createBufferIntegration({ env: {}, storeFactory: async () => { throw new Error("not used"); } });
  assert.deepEqual(await integration.status(), {
    connected: false,
    configured: false,
    missing: [
      "BUFFER_CLIENT_ID",
      "BUFFER_CLIENT_SECRET",
      "BUFFER_REDIRECT_URI (HTTPS, exata e registrada no Buffer)",
      "WARKA_ENCRYPTION_KEY (mínimo 32 bytes)"
    ]
  });
});

test("OAuth connect uses confidential client, one-time state, and PKCE; callback stores tokens privately", async () => {
  const store = memoryStore();
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url: String(url), options });
    assert.equal(String(url), "https://auth.buffer.com/token");
    const fields = new URLSearchParams(options.body);
    assert.equal(fields.get("grant_type"), "authorization_code");
    assert.equal(fields.get("client_id"), env.BUFFER_CLIENT_ID);
    assert.equal(fields.get("client_secret"), env.BUFFER_CLIENT_SECRET);
    assert.ok(fields.get("code_verifier"));
    assert.equal(fields.get("redirect_uri"), env.BUFFER_REDIRECT_URI);
    return jsonResponse({ access_token: "ACCESS-SECRET", refresh_token: "REFRESH-SECRET", token_type: "Bearer", expires_in: 3600, scope: "account:read posts:read posts:write offline_access" });
  };
  const integration = createBufferIntegration({ env, storeFactory: async () => store, fetchImpl, clock: () => NOW });
  const { url } = await integration.startAuthorization();
  const authorization = new URL(url);
  assert.equal(authorization.origin + authorization.pathname, "https://auth.buffer.com/auth");
  assert.equal(authorization.searchParams.get("client_id"), env.BUFFER_CLIENT_ID);
  assert.equal(authorization.searchParams.get("redirect_uri"), env.BUFFER_REDIRECT_URI);
  assert.equal(authorization.searchParams.get("scope"), "account:read posts:read posts:write offline_access assets:write");
  assert.equal(authorization.searchParams.get("code_challenge_method"), "S256");
  assert.equal(authorization.searchParams.get("prompt"), "consent");
  const before = await store.read();
  const verifier = before.pending.verifier;
  const { createHash } = await import("node:crypto");
  assert.equal(authorization.searchParams.get("code_challenge"), createHash("sha256").update(verifier, "ascii").digest("base64url"));

  assert.deepEqual(await integration.finishAuthorization({ code: "code-once", state: authorization.searchParams.get("state") }), { connected: true });
  const after = await store.read();
  assert.equal(after.pending, null);
  assert.equal(after.tokens.access_token, "ACCESS-SECRET");
  assert.equal(after.tokens.refresh_token, "REFRESH-SECRET");
  assert.deepEqual(await integration.status(), { connected: true, configured: true, expiresAt: new Date(NOW + 3_600_000).toISOString(), scopes: ["account:read", "posts:read", "posts:write", "offline_access"] });
  assert.equal(calls.length, 1);
  await assert.rejects(
    integration.finishAuthorization({ code: "code-replay", state: authorization.searchParams.get("state") }),
    { name: "BufferInvalidStateError" }
  );
  assert.equal(calls.length, 1);
});

test("OAuth callback consumes invalid state without calling token endpoint", async () => {
  const store = memoryStore();
  let requests = 0;
  const integration = createBufferIntegration({
    env,
    storeFactory: async () => store,
    fetchImpl: async () => { requests++; throw new Error("must not call network"); },
    clock: () => NOW
  });
  const { url } = await integration.startAuthorization();
  const state = new URL(url).searchParams.get("state");
  await assert.rejects(integration.finishAuthorization({ code: "secret-code", state: `${state}tampered` }), { name: "BufferInvalidStateError" });
  assert.equal(requests, 0);
  assert.equal((await store.read()).pending.state, state);
});

test("scheduled posts paginate, retain due dates, sort, and never invoke mutations", async () => {
  const { fetchImpl, calls } = paginatedPosts();
  const store = memoryStore({ version: 1, tokens: { access_token: "TOKEN", refresh_token: "REFRESH", expires_at: NOW + 3_600_000, scope: "account:read posts:read posts:write offline_access" }, pending: null });
  const integration = createBufferIntegration({ env, storeFactory: async () => store, fetchImpl, clock: () => NOW });
  assert.deepEqual(await integration.scheduledPosts(), {
    posts: [
      { id: "p-sooner", text: "First", dueAt: "2026-12-11T12:00:00Z", channel: { id: null, name: "LinkedIn", service: "linkedin" } },
      { id: "p-later", text: "Second", dueAt: "2026-12-12T12:00:00Z", channel: { id: null, name: "Instagram", service: "instagram" } }
    ],
    truncated: false
  });
  assert.equal(calls.length, 3);
});

test("single-use refresh token is rotated and durably saved before API call", async () => {
  const store = memoryStore({ version: 1, tokens: { access_token: "OLD", refresh_token: "REFRESH-OLD", expires_at: NOW - 1, scope: "account:read posts:read posts:write offline_access" }, pending: null });
  let refreshCalls = 0;
  let gqlCalls = 0;
  const fetchImpl = async (url, options) => {
    if (String(url) === "https://auth.buffer.com/token") {
      refreshCalls++;
      assert.equal(new URLSearchParams(options.body).get("refresh_token"), "REFRESH-OLD");
      await new Promise(resolve => setTimeout(resolve, 5));
      return jsonResponse({ access_token: "NEW", refresh_token: "REFRESH-NEW", expires_in: 3600, token_type: "Bearer", scope: "account:read posts:read posts:write offline_access" });
    }
    gqlCalls++;
    assert.equal(options.headers.Authorization, "Bearer NEW");
    return jsonResponse({ data: { account: { organizations: [] } } });
  };
  const integration = createBufferIntegration({ env, storeFactory: async () => store, fetchImpl, clock: () => NOW });
  const [a, b] = await Promise.all([integration.scheduledPosts(), integration.scheduledPosts()]);
  assert.deepEqual(a, { posts: [], truncated: false });
  assert.deepEqual(b, { posts: [], truncated: false });
  assert.equal(refreshCalls, 1);
  assert.equal(gqlCalls, 2);
  assert.equal((await store.read()).tokens.refresh_token, "REFRESH-NEW");
});

test("encrypted file store persists state without writing token plaintext", async () => {
  const directory = mkdtempSync(join(tmpdir(), "warka-buffer-test-"));
  const filePath = join(directory, "buffer.enc");
  try {
    const store = new EncryptedBufferFileStore({ filePath, secret: env.WARKA_ENCRYPTION_KEY });
    await store.update(data => {
      data.tokens = { access_token: "DO-NOT-LEAK-ACCESS", refresh_token: "DO-NOT-LEAK-REFRESH", expires_at: NOW };
    });
    const raw = readFileSync(filePath, "utf8");
    assert.doesNotMatch(raw, /DO-NOT-LEAK/);
    assert.equal((statSync(filePath).mode & 0o777), 0o600);
    const reloaded = new EncryptedBufferFileStore({ filePath, secret: env.WARKA_ENCRYPTION_KEY });
    assert.equal(reloaded.read().tokens.refresh_token, "DO-NOT-LEAK-REFRESH");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("admin routes are guarded and callback response does not reflect OAuth query secrets", async () => {
  const routes = new Map();
  const app = {
    get: (path, ...handlers) => routes.set(`GET ${path}`, handlers),
    post: (path, ...handlers) => routes.set(`POST ${path}`, handlers)
  };
  const store = memoryStore();
  const integration = createBufferIntegration({ env, storeFactory: async () => store, fetchImpl: async () => { throw new Error("unexpected"); }, clock: () => NOW });
  function requireAdmin(req, res, next) {
    if (req.headers.authorization !== "Bearer admin-test") return res.status(401).json({ error: "unauthorized" });
    return next();
  }
  registerBufferRoutes({ app, requireAdmin, buffer: integration });
  const response = () => ({
    statusCode: 200,
    headers: {},
    set(name, value) { this.headers[name.toLowerCase()] = value; return this; },
    status(value) { this.statusCode = value; return this; },
    json(value) { this.body = value; return this; },
    type(value) { this.contentType = value; return this; },
    send(value) { this.body = value; return this; },
    redirect(status, value) { this.statusCode = status; this.location = value; return this; }
  });
  const [guard, statusHandler] = routes.get("GET /api/buffer/status");
  const denied = response();
  await guard({ headers: {} }, denied, () => statusHandler({}, denied));
  assert.equal(denied.statusCode, 401);
  const accepted = response();
  await guard({ headers: { authorization: "Bearer admin-test" } }, accepted, () => statusHandler({}, accepted));
  assert.equal(accepted.statusCode, 200);
  assert.equal(accepted.headers["cache-control"], "no-store, no-cache, must-revalidate");
  assert.deepEqual(accepted.body, { connected: false, configured: true, expiresAt: null, scopes: [] });

  const callbackHandler = routes.get("GET /api/buffer/callback")[0];
  const callback = response();
  await callbackHandler({ query: { error: "denied", error_description: "sensitive-description", code: "provider-code-must-not-appear", state: "wrong-state" } }, callback);
  assert.equal(callback.statusCode, 303);
  assert.equal(callback.location, "/api/buffer/callback/result/failed");
  assert.doesNotMatch(callback.location, /provider-code-must-not-appear|sensitive-description|denied|wrong-state/);
  assert.equal(callback.headers["referrer-policy"], "no-referrer");
  const resultHandler = routes.get("GET /api/buffer/callback/result/failed")[0];
  const result = response();
  await resultHandler({}, result);
  assert.equal(result.statusCode, 200);
  assert.match(result.body, /conexão não foi concluída/i);
  assert.doesNotMatch(result.body, /provider-code-must-not-appear|sensitive-description|denied|wrong-state/);
  assert.equal(result.headers["content-security-policy"].includes("default-src 'none'"), true);
});

test("scheduled posts retry transient Buffer rate limits on reads only", async () => {
  const store = memoryStore({ version: 1, tokens: { access_token: "TOKEN", refresh_token: "REFRESH", expires_at: NOW + 3_600_000, scope: "account:read posts:read posts:write offline_access" }, pending: null });
  const sleeps = [];
  let orgCalls = 0;
  const fetchImpl = async (url, options = {}) => {
    const body = JSON.parse(options.body);
    if (body.query.includes("WarkaBufferOrganizations")) {
      orgCalls++;
      if (orgCalls === 1) return new Response(JSON.stringify({ error: "slow down" }), { status: 429, headers: { "Content-Type": "application/json", "Retry-After": "1" } });
      if (orgCalls === 2) return jsonResponse({ errors: [{ message: "limited", extensions: { code: "RATE_LIMITED" } }] });
      return jsonResponse({ data: { account: { organizations: [{ id: "org-1", name: "Primary" }] } } });
    }
    return jsonResponse({ data: { posts: { edges: [], pageInfo: { hasNextPage: false, endCursor: null } } } });
  };
  const integration = createBufferIntegration({ env, storeFactory: async () => store, fetchImpl, clock: () => NOW, sleepImpl: async ms => { sleeps.push(ms); } });
  assert.deepEqual(await integration.scheduledPosts(), { posts: [], truncated: false });
  assert.equal(orgCalls, 3);
  assert.deepEqual(sleeps, [1000, 1500]);
});

test("scheduled posts surface a specific rate-limit error after read retries", async () => {
  const store = memoryStore({ version: 1, tokens: { access_token: "TOKEN", refresh_token: "REFRESH", expires_at: NOW + 3_600_000, scope: "account:read posts:read posts:write offline_access" }, pending: null });
  let calls = 0;
  const fetchImpl = async () => { calls++; return jsonResponse({ error: "slow down" }, 429); };
  const integration = createBufferIntegration({ env, storeFactory: async () => store, fetchImpl, clock: () => NOW, sleepImpl: async () => {} });
  await assert.rejects(integration.scheduledPosts(), { name: "BufferRateLimitError" });
  assert.equal(calls, 3);
});
