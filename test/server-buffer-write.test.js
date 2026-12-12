import test from "node:test";
import assert from "node:assert/strict";
import { createBufferIntegration } from "../server/buffer.js";
import { registerBufferRoutes } from "../server/buffer-routes.js";

const NOW = Date.parse("2026-12-10T10:00:00.000Z");
const env = {
  BUFFER_CLIENT_ID: "client-test",
  BUFFER_CLIENT_SECRET: "not-used-by-tests",
  BUFFER_REDIRECT_URI: "https://warka.example/api/buffer/callback",
  WARKA_ENCRYPTION_KEY: "a-test-encryption-key-at-least-32-bytes-long"
};
const scope = "account:read posts:read posts:write offline_access";

function memoryStore() {
  const state = { version: 1, tokens: { access_token: "TEST-TOKEN", refresh_token: "TEST-REFRESH", expires_at: NOW + 3_600_000, scope }, pending: null };
  return {
    read: async () => structuredClone(state),
    update: async fn => { const next = structuredClone(state); await fn(next); Object.assign(state, next); return structuredClone(state); }
  };
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function channel(id, service = "twitter", type = "profile", extra = {}) {
  return { id, name: `${service} channel`, displayName: `${service} display`, service, type, hasActiveMemberDevice: true, ...extra };
}

function fakeFetch({ mutationResult, mutationFailure, calls = [] } = {}) {
  const fetchImpl = async (url, options) => {
    const request = JSON.parse(options.body);
    calls.push({ request, url: String(url) });
    if (request.query.includes("WarkaBufferOrganizations")) {
      return jsonResponse({ data: { account: { organizations: [{ id: "org-a", name: "Org A" }, { id: "org-b", name: "Org B" }] } } });
    }
    if (request.query.includes("WarkaBufferChannels")) {
      const orgId = request.variables.organizationId;
      const rows = orgId === "org-a"
        ? [channel("ch-tiktok"), channel("ch-instagram-profile", "instagram", "profile"), channel("ch-fb-group", "facebook", "group")]
        : [channel("ch-youtube", "youtube", "page")];
      return jsonResponse({ data: { channels: rows } });
    }
    if (request.query.includes("WarkaBufferScheduledPosts")) {
      return jsonResponse({ data: { posts: { edges: [
        { cursor: "edge-1", node: { id: "post-1", text: "explicit confirmation",
          dueAt: "2026-12-11T12:00:00Z", channel: { id: "ch-tiktok", name: "twitter channel", service: "twitter" } } }
      ], pageInfo: { hasNextPage: false, endCursor: null } } } });
    }
    if (request.query.includes("WarkaBufferCreatePost")) {
      if (mutationFailure) throw mutationFailure;
      return jsonResponse({ data: { createPost: mutationResult || { post: { id: "post-1", text: "Drafted text", dueAt: "2026-12-11T12:00:00Z" } } } });
    }
    throw new Error("Unexpected simulated API request");
  };
  return { fetchImpl, calls };
}

function integrationFor(options = {}) {
  const simulated = fakeFetch(options);
  return {
    ...simulated,
    integration: createBufferIntegration({ env, storeFactory: async () => memoryStore(), fetchImpl: simulated.fetchImpl, clock: () => NOW })
  };
}

test("channels aggregates documented fields by organization, without trusting client data", async () => {
  const { integration, calls } = integrationFor();
  const result = await integration.channels();
  assert.deepEqual(result.channels.map(item => item.organizationId), ["org-a", "org-a", "org-a", "org-b"]);
  assert.deepEqual(result.channels[0], {
    id: "ch-tiktok", name: "twitter channel", displayName: "twitter display", service: "twitter", type: "profile",
    hasActiveMemberDevice: true, organizationId: "org-a"
  });
  assert.equal(calls.filter(call => call.request.query.includes("WarkaBufferChannels")).length, 2);
  assert.ok(calls.every(call => call.url === "https://api.buffer.com"));
});

test("custom schedule validates organization-scoped channel and calls createPost once", async () => {
  const { integration, calls } = integrationFor();
  const result = await integration.createPost({
    organizationId: "org-a", channelId: "ch-tiktok", text: "Drafted text", mode: "customScheduled",
    dueAt: "2026-12-11T12:00:00.000Z", schedulingType: "automatic"
  });
  assert.deepEqual(result, { post: { id: "post-1", text: "Drafted text", dueAt: "2026-12-11T12:00:00Z" } });
  const mutations = calls.filter(call => call.request.query.includes("WarkaBufferCreatePost"));
  assert.equal(mutations.length, 1);
  assert.deepEqual(mutations[0].request.variables.input, {
    channelId: "ch-tiktok", text: "Drafted text", mode: "customScheduled",
    schedulingType: "automatic", dueAt: "2026-12-11T12:00:00.000Z"
  });
});

test("addToQueue omits dueAt and rejects unsupported channels and delivery modes", async () => {
  const { integration, calls } = integrationFor();
  await integration.createPost({ organizationId: "org-a", channelId: "ch-tiktok", text: "Queue", mode: "addToQueue", schedulingType: "automatic" });
  const mutation = calls.find(call => call.request.query.includes("WarkaBufferCreatePost"));
  assert.equal(mutation.request.variables.input.dueAt, undefined);
  await assert.rejects(
    integration.createPost({ organizationId: "org-a", channelId: "ch-instagram-profile", text: "No media", mode: "addToQueue", schedulingType: "automatic" }),
    { name: "BufferInvalidInputError" }
  );
  await assert.rejects(
    integration.createPost({ organizationId: "org-a", channelId: "ch-tiktok", text: "No notification", mode: "addToQueue", schedulingType: "notification" }),
    { name: "BufferSchedulingUnsupportedError" }
  );
  assert.equal(calls.filter(call => call.request.query.includes("WarkaBufferCreatePost")).length, 1);
});

test("invalid, past, non-UTC, and cross-organization inputs never invoke mutation", async () => {
  const { integration, calls } = integrationFor();
  const base = { organizationId: "org-a", channelId: "ch-tiktok", text: "text", mode: "customScheduled", schedulingType: "automatic" };
  for (const dueAt of ["2026-12-10T09:59:59Z", "2026-12-11T12:00:00-03:00", "2026-02-30T12:00:00Z"]) {
    await assert.rejects(integration.createPost({ ...base, dueAt }), { name: "BufferInvalidInputError" });
  }
  await assert.rejects(integration.createPost({ ...base, organizationId: "org-b", dueAt: "2026-12-11T12:00:00Z" }), { name: "BufferChannelNotFoundError" });
  await assert.rejects(integration.createPost({ ...base, dueAt: "2026-12-11T12:00:00Z", extra: "no" }), { name: "BufferInvalidInputError" });
  assert.equal(calls.filter(call => call.request.query.includes("WarkaBufferCreatePost")).length, 0);
});

test("mutation timeout is reported indeterminate and is never retried", async () => {
  const { integration, calls } = integrationFor({ mutationFailure: new Error("simulated timeout") });
  await assert.rejects(
    integration.createPost({ organizationId: "org-a", channelId: "ch-tiktok", text: "possibly accepted", mode: "addToQueue", schedulingType: "automatic" }),
    { name: "BufferWriteIndeterminateError" }
  );
  assert.equal(calls.filter(call => call.request.query.includes("WarkaBufferCreatePost")).length, 1);
});

test("new private routes require admin, JSON and same-site origin; errors hide upstream details", async () => {
  const routes = new Map();
  const app = { get: (path, ...handlers) => routes.set(`GET ${path}`, handlers), post: (path, ...handlers) => routes.set(`POST ${path}`, handlers) };
  const { integration } = integrationFor();
  registerBufferRoutes({ app, requireAdmin: (req, res, next) => req.headers.authorization === "Bearer admin" ? next() : res.status(401).json({ error: "unauthorized" }), buffer: integration });
  const handlers = routes.get("POST /api/buffer/posts");
  assert.equal(handlers.length, 3);
  function response() {
    return { statusCode: 200, headers: {}, set(k, v) { this.headers[k.toLowerCase()] = v; return this; }, status(v) { this.statusCode = v; return this; }, json(v) { this.body = v; return this; } };
  }
  const originBefore = process.env.WARKA_ALLOWED_ORIGIN;
  process.env.WARKA_ALLOWED_ORIGIN = "https://warka.example";
  try {
    const denied = response();
    await handlers[0]({ headers: {} }, denied, () => {});
    assert.equal(denied.statusCode, 401);
    const csrfDenied = response();
    await handlers[1]({ headers: { "content-type": "application/json", origin: "https://evil.example" } }, csrfDenied, () => {});
    assert.equal(csrfDenied.statusCode, 403);
    assert.deepEqual(csrfDenied.body, { error: "csrf_rejected" });
  } finally {
    if (originBefore === undefined) delete process.env.WARKA_ALLOWED_ORIGIN;
    else process.env.WARKA_ALLOWED_ORIGIN = originBefore;
  }
});

test("post route requires literal confirmation and keeps idempotency intact", async () => {
  const routes = new Map();
  const app = { get: (path, ...handlers) => routes.set(`GET ${path}`, handlers), post: (path, ...handlers) => routes.set(`POST ${path}`, handlers) };
  const { integration, calls } = integrationFor();
  registerBufferRoutes({ app, requireAdmin: (_req, _res, next) => next(), buffer: integration });
  const handler = routes.get("POST /api/buffer/posts")[2];
  const base = { organizationId: "org-a", channelId: "ch-tiktok", text: "explicit confirmation", mode: "addToQueue", schedulingType: "automatic" };
  const response = () => ({ statusCode: 200, set() { return this; }, status(value) { this.statusCode = value; return this; }, json(value) { this.body = value; return this; } });
  for (const body of [base, { ...base, confirmed: false }, { ...base, confirmed: 1 }, { ...base, confirmed: "true" }, { ...base, confirmed: {} }]) {
    const res = response();
    await handler({ headers: { "idempotency-key": "explicit-confirmation-key-001" }, body }, res);
    assert.equal(res.statusCode, 400);
    assert.deepEqual(res.body, { error: "confirmation_required" });
  }
  assert.equal(calls.length, 0, "invalid confirmation must not make any upstream call");

  const req = { headers: { "idempotency-key": "explicit-confirmation-key-001" }, body: { ...base, confirmed: true } };
  const accepted = response();
  await handler(req, accepted);
  assert.equal(accepted.statusCode, 201);
  const replay = response();
  await handler(req, replay);
  assert.equal(replay.statusCode, 201);
  assert.deepEqual(replay.body, accepted.body);
  const mutations = calls.filter(call => call.request.query.includes("WarkaBufferCreatePost"));
  assert.equal(mutations.length, 1, "same idempotency key must not create a second post");
  assert.equal(mutations[0].request.variables.input.confirmed, undefined, "confirmation must not leak into Buffer's post payload");
});

test("OAuth rejects authorization that omits any required write scope", async () => {
  const store = memoryStore();
  let requests = 0;
  const integration = createBufferIntegration({
    env,
    storeFactory: async () => store,
    clock: () => NOW,
    fetchImpl: async () => {
      requests++;
      return jsonResponse({ access_token: "ACCESS", refresh_token: "REFRESH", token_type: "Bearer", expires_in: 3600, scope: "account:read posts:read offline_access" });
    }
  });
  const { url } = await integration.startAuthorization();
  await assert.rejects(integration.finishAuthorization({ code: "mock-code", state: new URL(url).searchParams.get("state") }), { name: "BufferScopeError" });
  assert.equal(requests, 1);
  assert.equal((await store.read()).tokens.access_token, "TEST-TOKEN");
});
