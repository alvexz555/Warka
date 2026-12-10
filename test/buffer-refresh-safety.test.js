import test from "node:test";
import assert from "node:assert/strict";
import { createBufferIntegration } from "../server/buffer.js";

const NOW = Date.parse("2026-12-10T10:00:00.000Z");
const env = {
  BUFFER_CLIENT_ID: "client-test",
  BUFFER_CLIENT_SECRET: "client-secret-test",
  BUFFER_REDIRECT_URI: "https://warka.example/api/buffer/callback",
  WARKA_ENCRYPTION_KEY: "a-test-encryption-key-that-is-at-least-32-bytes-long"
};
const scope = "account:read posts:read posts:write offline_access";
const expiredTokens = () => ({
  access_token: "ACCESS-OLD",
  refresh_token: "REFRESH-OLD",
  expires_at: NOW - 1,
  scope
});

function memoryStore(initial = { version: 1, tokens: expiredTokens(), pending: null }) {
  let state = structuredClone(initial);
  let queue = Promise.resolve();
  return {
    async read() { return structuredClone(state); },
    async update(mutator) {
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

function tokenResponse(access = "ACCESS-NEW", refresh = "REFRESH-NEW") {
  return new Response(JSON.stringify({
    access_token: access,
    refresh_token: refresh,
    token_type: "Bearer",
    expires_in: 3600,
    scope
  }), { status: 200, headers: { "Content-Type": "application/json" } });
}

function graphResponse() {
  return new Response(JSON.stringify({ data: { account: { organizations: [] } } }), {
    status: 200, headers: { "Content-Type": "application/json" }
  });
}

function integration(store, fetchImpl, clock = () => NOW) {
  return createBufferIntegration({ env, storeFactory: async () => store, fetchImpl, clock });
}

test("getStore drops a rejected initialization and recovers on the next attempt", async () => {
  const store = memoryStore({ version: 1, tokens: { ...expiredTokens(), expires_at: NOW + 3_600_000 }, pending: null });
  let attempts = 0;
  const buffer = createBufferIntegration({
    env,
    storeFactory: async () => {
      attempts++;
      if (attempts === 1) throw new Error("temporary store outage");
      return store;
    },
    fetchImpl: async () => { throw new Error("no network expected"); },
    clock: () => NOW
  });

  await assert.rejects(buffer.status(), /temporary store outage/);
  assert.deepEqual(await buffer.status(), {
    connected: true,
    configured: true,
    expiresAt: new Date(NOW + 3_600_000).toISOString(),
    scopes: scope.split(" ")
  });
  assert.equal(attempts, 2);
});

test("refresh claim is persisted before network; uncertain network failure requires reauthorization and blocks reuse", async () => {
  const store = memoryStore();
  let calls = 0;
  const first = integration(store, async (_url, options) => {
    calls++;
    assert.equal(new URLSearchParams(options.body).get("refresh_token"), "REFRESH-OLD");
    assert.ok((await store.read()).refresh_pending?.id, "claim must be durable before fetch");
    throw new Error("response was lost after request delivery");
  });

  await assert.rejects(first.scheduledPosts(), { name: "BufferReauthorizationRequiredError" });
  assert.ok((await store.read()).refresh_pending?.id);

  const second = integration(store, async () => { calls++; throw new Error("must not reuse old refresh token"); });
  await assert.rejects(second.scheduledPosts(), { name: "BufferReauthorizationRequiredError" });
  assert.equal(calls, 1);
});

test("crash after submitting a rotation leaves a durable claim and another process cannot send it again", async () => {
  const store = memoryStore();
  let requests = 0;
  const crashedWorker = integration(store, async () => {
    requests++;
    assert.ok((await store.read()).refresh_pending?.id);
    // Simulate the worker dying after Buffer may have consumed the one-time token.
    throw new Error("simulated worker crash");
  });
  await assert.rejects(crashedWorker.scheduledPosts(), { name: "BufferReauthorizationRequiredError" });

  const replacementWorker = integration(store, async () => { requests++; return tokenResponse(); });
  await assert.rejects(replacementWorker.scheduledPosts(), { name: "BufferReauthorizationRequiredError" });
  assert.equal(requests, 1);
});

test("parallel integrations atomically claim one refresh token only once", async () => {
  const store = memoryStore();
  let calls = 0;
  let releaseFetch;
  const gate = new Promise(resolve => { releaseFetch = resolve; });
  const sharedFetch = async url => {
    if (String(url) === "https://auth.buffer.com/token") {
      calls++;
      assert.ok((await store.read()).refresh_pending?.id);
      await gate;
      return tokenResponse();
    }
    return graphResponse();
  };
  const a = integration(store, sharedFetch);
  const b = integration(store, sharedFetch);

  const first = a.scheduledPosts();
  // Let the first caller claim and enter fetch before the second attempts its claim.
  while (calls === 0) await new Promise(resolve => setImmediate(resolve));
  const second = b.scheduledPosts();
  const secondResult = await Promise.allSettled([second]);
  assert.equal(secondResult[0].status, "rejected");
  assert.equal(secondResult[0].reason.name, "BufferReauthorizationRequiredError");
  releaseFetch();
  assert.deepEqual(await first, { posts: [], truncated: false });
  assert.equal(calls, 1);
  const saved = await store.read();
  assert.equal(saved.tokens.refresh_token, "REFRESH-NEW");
  assert.equal(saved.refresh_pending, null);
});

test("failed persistence of rotated credentials keeps the claim and never retries old token", async () => {
  const durableStore = memoryStore();
  let updates = 0;
  const store = {
    read: () => durableStore.read(),
    update: async mutator => {
      updates++;
      if (updates === 2) throw new Error("simulated persistence outage after Buffer success");
      return durableStore.update(mutator);
    }
  };
  let calls = 0;
  const first = integration(store, async () => { calls++; return tokenResponse(); });
  await assert.rejects(first.scheduledPosts(), { name: "BufferReauthorizationRequiredError" });
  assert.ok((await durableStore.read()).refresh_pending?.id);
  assert.equal((await durableStore.read()).tokens.refresh_token, "REFRESH-OLD");

  const second = integration(store, async () => { calls++; return tokenResponse(); });
  await assert.rejects(second.scheduledPosts(), { name: "BufferReauthorizationRequiredError" });
  assert.equal(calls, 1);
});

test("claim persistence failure prevents the external refresh call", async () => {
  const base = memoryStore();
  const store = {
    read: () => base.read(),
    update: async () => { throw new Error("claim could not be persisted"); }
  };
  let calls = 0;
  const buffer = integration(store, async () => { calls++; return tokenResponse(); });
  await assert.rejects(buffer.scheduledPosts(), /claim could not be persisted/);
  assert.equal(calls, 0);
});

test("successful fresh authorization clears a stranded refresh claim", async () => {
  const store = memoryStore({
    version: 1,
    tokens: expiredTokens(),
    pending: null,
    refresh_pending: { id: "abandoned-claim", started_at: NOW - 1000 }
  });
  const buffer = integration(store, async url => {
    assert.equal(String(url), "https://auth.buffer.com/token");
    return tokenResponse("ACCESS-AUTHORIZED", "REFRESH-AUTHORIZED");
  });
  const { url } = await buffer.startAuthorization();
  const state = new URL(url).searchParams.get("state");
  assert.deepEqual(await buffer.finishAuthorization({ code: "authorization-code", state }), { connected: true });
  const saved = await store.read();
  assert.equal(saved.tokens.refresh_token, "REFRESH-AUTHORIZED");
  assert.equal(saved.refresh_pending, null);
});

test("refresh response that repeats the single-use token is rejected and preserves the claim", async () => {
  const store = memoryStore();
  const calls = [];
  const buffer = integration(store, async url => {
    calls.push(String(url));
    if (String(url) === "https://auth.buffer.com/token") return tokenResponse("ACCESS-ROTATED", "REFRESH-OLD");
    throw new Error("GraphQL must not run after an unsafe rotation response");
  });

  await assert.rejects(buffer.scheduledPosts(), { name: "BufferReauthorizationRequiredError" });
  const saved = await store.read();
  assert.ok(saved.refresh_pending?.id, "uncertain refresh claim must remain durable");
  assert.equal(saved.tokens.refresh_token, "REFRESH-OLD");
  assert.deepEqual(calls, ["https://auth.buffer.com/token"]);
  const status = await buffer.status();
  assert.equal(status.connected, false);
  assert.equal(status.reauthorizationRequired, true);
  assert.equal(JSON.stringify(status).includes("REFRESH-OLD"), false);
  assert.equal(JSON.stringify(status).includes("ACCESS-OLD"), false);
});

test("valid access token remains usable without attempting refresh", async () => {
  const store = memoryStore({
    version: 1,
    tokens: { ...expiredTokens(), expires_at: NOW + 3_600_000 },
    pending: null,
    refresh_pending: { id: "old-uncertain-claim", started_at: NOW - 1000 }
  });
  const calls = [];
  const buffer = integration(store, async url => {
    calls.push(String(url));
    return graphResponse();
  });
  assert.deepEqual(await buffer.scheduledPosts(), { posts: [], truncated: false });
  assert.deepEqual(calls, ["https://api.buffer.com"]);
  const status = await buffer.status();
  assert.equal(status.connected, true);
  assert.equal(status.reauthorizationRequired, false);
  assert.equal(JSON.stringify(status).includes("REFRESH-OLD"), false);
});
