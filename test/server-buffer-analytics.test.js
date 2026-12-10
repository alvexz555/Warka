import test from "node:test";
import assert from "node:assert/strict";
import { createBufferAnalytics } from "../server/buffer-analytics.js";
import { registerBufferRoutes } from "../server/buffer-routes.js";

const NOW = Date.parse("2026-12-10T15:00:00.000Z");
const KEY = "personal-key-test-secret";
const ADMIN = "admin-test-secret";

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function mockApi({ failAt = null } = {}) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url: String(url), options, body: JSON.parse(options.body) });
    assert.equal(String(url), "https://api.buffer.com");
    assert.equal(options.method, "POST");
    assert.equal(options.headers.Authorization, `Bearer ${KEY}`);
    assert.ok(options.signal);
    const { query, variables } = calls.at(-1).body;
    if (failAt === calls.length) return jsonResponse({ errors: [{ message: `private upstream detail ${KEY}` }] });
    if (query.includes("WarkaBufferAnalyticsOrganizations")) {
      return jsonResponse({ data: { account: { organizations: [{ id: "org-own" }] } } });
    }
    if (query.includes("WarkaBufferAnalyticsChannels")) {
      assert.deepEqual(variables, { organizationId: "org-own" });
      return jsonResponse({ data: { channels: [{ id: "channel-own" }] } });
    }
    assert.match(query, /aggregatedPostMetrics/);
    assert.doesNotMatch(query, /mutation/i);
    assert.deepEqual(variables, { input: {
      organizationId: "org-own",
      startDateTime: "2026-11-10T15:00:00.000Z",
      endDateTime: "2026-12-10T15:00:00.000Z",
      channelIds: ["channel-own"]
    } });
    return jsonResponse({ data: { aggregatedPostMetrics: {
      metrics: [
        { type: "postCount", value: 3, unit: "count" },
        { type: "impressions", value: 0, unit: "count" },
        { type: "engagementRate", value: 2.5, unit: "percentage" }
      ],
      metricsUpdatedAt: "2026-12-09T11:30:00.000Z"
    } } });
  };
  return { fetchImpl, calls };
}

function routeHarness({ analytics, authorized = true } = {}) {
  const routes = new Map();
  const app = {
    get: (path, ...handlers) => routes.set(`GET ${path}`, handlers),
    post: (path, ...handlers) => routes.set(`POST ${path}`, handlers)
  };
  registerBufferRoutes({
    app,
    requireAdmin: (req, res, next) => authorized ? next() : res.status(401).json({ error: "Não autorizado." }),
    buffer: { status() {}, channels() {}, scheduledPosts() {}, startAuthorization() {}, finishAuthorization() {}, createPost() {} },
    analytics,
    frontendOrigin: undefined
  });
  return routes;
}

function response() {
  return {
    statusCode: 200,
    headers: {},
    set(name, value) { this.headers[name.toLowerCase()] = value; return this; },
    status(value) { this.statusCode = value; return this; },
    json(value) { this.body = value; return this; }
  };
}

async function callRoute(routes, req) {
  const handlers = routes.get("GET /api/buffer/analytics");
  const res = response();
  for (const handler of handlers) {
    let nextCalled = false;
    await handler(req, res, () => { nextCalled = true; });
    if (!nextCalled) break;
  }
  return res;
}

test("analytics returns not_configured without making an upstream request", async () => {
  let requests = 0;
  const analytics = createBufferAnalytics({ env: {}, fetchImpl: async () => { requests++; }, clock: () => NOW });
  await assert.rejects(analytics.getMetrics({ organizationId: "org-own", channelId: "channel-own" }), { name: "BufferAnalyticsNotConfiguredError" });
  assert.equal(requests, 0);

  const res = await callRoute(routeHarness({ analytics }), { query: { organizationId: "org-own", channelId: "channel-own" } });
  assert.equal(res.statusCode, 503);
  assert.deepEqual(res.body, { error: "not_configured" });
});

test("analytics validates ownership, uses selected channel and defaults to the last 30 days", async () => {
  const { fetchImpl, calls } = mockApi();
  const analytics = createBufferAnalytics({ env: { BUFFER_PERSONAL_API_KEY: KEY }, fetchImpl, clock: () => NOW });
  const result = await analytics.getMetrics({ organizationId: "org-own", channelId: "channel-own" });
  assert.deepEqual(result, {
    organizationId: "org-own",
    channelId: "channel-own",
    period: { startDateTime: "2026-11-10T15:00:00.000Z", endDateTime: "2026-12-10T15:00:00.000Z" },
    metrics: [
      { type: "postCount", value: 3, unit: "count" },
      { type: "impressions", value: 0, unit: "count" },
      { type: "engagementRate", value: 2.5, unit: "percentage" }
    ],
    metricsUpdatedAt: "2026-12-09T11:30:00.000Z"
  });
  assert.equal(calls.length, 3);
  assert.ok(calls.every(call => !/mutation/i.test(call.body.query)));
  assert.equal(JSON.stringify(result).includes(KEY), false);
});

test("analytics route is admin-protected and responds with no-store headers", async () => {
  let requests = 0;
  const analytics = { getMetrics: async () => { requests++; return { metrics: [] }; } };
  const routes = routeHarness({ analytics, authorized: false });
  const res = await callRoute(routes, { query: { organizationId: "org-own", channelId: "channel-own" } });
  assert.equal(res.statusCode, 401);
  assert.deepEqual(res.body, { error: "Não autorizado." });
  assert.equal(requests, 0);

  const allowed = await callRoute(routeHarness({ analytics }), { query: { organizationId: "org-own", channelId: "channel-own" } });
  assert.equal(allowed.statusCode, 200);
  assert.equal(allowed.headers["cache-control"], "no-store, no-cache, must-revalidate");
});

test("upstream errors are sanitized and do not disclose the personal key or GraphQL detail", async () => {
  const { fetchImpl } = mockApi({ failAt: 3 });
  const analytics = createBufferAnalytics({ env: { BUFFER_PERSONAL_API_KEY: KEY }, fetchImpl, clock: () => NOW });
  const res = await callRoute(routeHarness({ analytics }), { query: { organizationId: "org-own", channelId: "channel-own" } });
  assert.equal(res.statusCode, 502);
  assert.deepEqual(res.body, { error: "buffer_unavailable" });
  assert.equal(JSON.stringify(res.body).includes(KEY), false);
  assert.equal(JSON.stringify(res.body).includes("private upstream detail"), false);
});

test("bad periods, foreign channels, and unexpected query params fail before metrics requests", async () => {
  const { fetchImpl, calls } = mockApi();
  const analytics = createBufferAnalytics({ env: { BUFFER_PERSONAL_API_KEY: KEY }, fetchImpl, clock: () => NOW });
  await assert.rejects(analytics.getMetrics({
    organizationId: "org-own", channelId: "channel-own",
    startDateTime: "2026-11-09T14:59:59Z", endDateTime: "2026-12-10T15:00:00Z"
  }), { name: "BufferAnalyticsInvalidInputError" });
  assert.equal(calls.length, 0);
  await assert.rejects(analytics.getMetrics({
    organizationId: "org-own", channelId: "channel-own",
    startDateTime: "2026-02-30T15:00:00Z", endDateTime: "2026-03-01T15:00:00Z"
  }), { name: "BufferAnalyticsInvalidInputError" });
  assert.equal(calls.length, 0);

  await assert.rejects(analytics.getMetrics({ organizationId: "org-own", channelId: "foreign" }), { name: "BufferAnalyticsChannelNotFoundError" });
  assert.equal(calls.length, 2);

  const invalidRoute = await callRoute(routeHarness({ analytics }), { query: {
    organizationId: "org-own", channelId: "channel-own", allOrganizations: "true"
  } });
  assert.equal(invalidRoute.statusCode, 400);
  assert.deepEqual(invalidRoute.body, { error: "invalid_analytics_input" });
  assert.equal(calls.length, 2);
});
