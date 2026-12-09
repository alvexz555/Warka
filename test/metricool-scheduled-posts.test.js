import test from "node:test";
import assert from "node:assert/strict";
import {
  callMetricoolTool,
  findScheduledPostsTool,
  validateScheduledPostsQuery
} from "../server/metricool-tools.js";
import {
  fetchScheduledPosts,
  registerScheduledPostsRoute
} from "../server/metricool-scheduled-posts.js";

const schema = {
  type: "object",
  required: ["blog_id", "start", "end", "timezone"],
  properties: {
    blog_id: { type: "integer", minimum: 1 },
    start: { type: "string" },
    end: { type: "string" },
    timezone: { type: "string" },
    extendedRange: { type: "boolean" }
  }
};
const tool = { name: "get_scheduled_posts", inputSchema: schema };
const validQuery = {
  blog_id: "98765", start: "2026-12-01", end: "2026-12-31",
  timezone: "America/Sao_Paulo", extendedRange: "true"
};

test("discovers only the exact scheduled-post tool with all documented schema fields", () => {
  assert.equal(findScheduledPostsTool([
    { name: "update_scheduled_posts", inputSchema: schema },
    { name: "get_scheduled_posts", description: "similar but incomplete", inputSchema: { properties: { blog_id: {} } } },
    tool
  ]), tool);
  assert.equal(findScheduledPostsTool([{ ...tool, name: "getScheduledPosts" }]), null);
  assert.equal(findScheduledPostsTool([]), null);
});

test("validates dates, timezone, blog id, and optional extendedRange", () => {
  assert.deepEqual(validateScheduledPostsQuery(validQuery).value, {
    blog_id: 98765, start: "2026-12-01", end: "2026-12-31",
    timezone: "America/Sao_Paulo", extendedRange: true
  });
  assert.equal(validateScheduledPostsQuery({ ...validQuery, blog_id: "9007199254740991" }).value.blog_id, Number.MAX_SAFE_INTEGER);
  assert.equal(validateScheduledPostsQuery({ ...validQuery, extendedRange: "false" }).value.extendedRange, false);
  assert.equal(validateScheduledPostsQuery(Object.fromEntries(Object.entries(validQuery).filter(([key]) => key !== "extendedRange"))).value.extendedRange, false);

  for (const query of [
    { ...validQuery, start: "2026-02-30" },
    { ...validQuery, start: "2026-12-31", end: "2026-12-01" },
    { ...validQuery, timezone: "Mars/Olympus" },
    { ...validQuery, timezone: "America%2FSao_Paulo" },
    { ...validQuery, extendedRange: "yes" },
    { ...validQuery, unexpected: "x" },
    { ...validQuery, blog_id: "0" },
    { ...validQuery, blog_id: "-1" },
    { ...validQuery, blog_id: "1.5" },
    { ...validQuery, blog_id: "1e3" },
    { ...validQuery, blog_id: "9007199254740992" },
    { ...validQuery, blog_id: ["1", "2"] }
  ]) assert.ok(validateScheduledPostsQuery(query).error, JSON.stringify(query));
});

test("calls discovered read-only tool with validated arguments and preserves an empty list", async () => {
  let invocation;
  const emptyResult = { content: [{ type: "text", text: "[]" }] };
  const response = await fetchScheduledPosts(
    { async listTools() { return { tools: [tool] }; } },
    validateScheduledPostsQuery(validQuery).value,
    async (...args) => { invocation = args; return emptyResult; }
  );
  assert.deepEqual(invocation[1], { name: "get_scheduled_posts", inputSchema: schema });
  assert.deepEqual(invocation[2], {
    blog_id: 98765, start: "2026-12-01", end: "2026-12-31",
    timezone: "America%2FSao_Paulo", extendedRange: true
  });
  assert.deepEqual(response, { ok: true, tool: "get_scheduled_posts", result: emptyResult });
});

test("treats a textual MCP failure as an error even without isError", async () => {
  await assert.rejects(fetchScheduledPosts(
    { async listTools() { return { tools: [tool] }; } },
    validateScheduledPostsQuery(validQuery).value,
    async () => ({ content: [{ type: "text", text: "Failed to get scheduled posts" }] })
  ), error => error.name === "MetricoolToolExecutionError" &&
    error.message === "Failed to get scheduled posts" &&
    error.toolArguments.blog_id === 98765 && error.toolArguments.timezone === "America%2FSao_Paulo");
});

test("surfaces Metricool MCP tool errors with the operation and safe arguments", async () => {
  await assert.rejects(fetchScheduledPosts(
    { async listTools() { return { tools: [tool] }; } },
    validateScheduledPostsQuery(validQuery).value,
    (client, discoveredTool, args) => callMetricoolTool({
      async callTool(request) {
        assert.equal(request.name, discoveredTool.name);
        assert.deepEqual(request.arguments, args);
        return { isError: true, content: [{ type: "text", text: "Invalid blog_id" }] };
      }
    }, discoveredTool, args)
  ), error => error.name === "MetricoolToolExecutionError" && error.message === "Invalid blog_id" &&
    error.toolName === "get_scheduled_posts" && error.toolArguments.blog_id === 98765 &&
    error.toolArguments.timezone === "America%2FSao_Paulo");
});

test("fails closed when discovery/schema is absent and propagates MCP tool errors", async () => {
  const client = { async listTools() { return { tools: [{ name: "post_scheduled_content", inputSchema: schema }] }; } };
  await assert.rejects(fetchScheduledPosts(client, validateScheduledPostsQuery(validQuery).value, async () => {}), error =>
    error.name === "MetricoolToolExecutionError" && /schema esperado/.test(error.message));

  await assert.rejects(fetchScheduledPosts(
    { async listTools() { return { tools: [tool] }; } },
    validateScheduledPostsQuery(validQuery).value,
    async () => { throw new Error("Metricool unavailable"); }
  ), /Metricool unavailable/);
});

test("route rejects invalid input before connecting and invokes the read operation for valid requests", async () => {
  let route;
  let connections = 0;
  let argsUsed;
  const app = { get(path, ...handlers) { assert.equal(path, "/api/metricool/scheduled-posts"); route = handlers.at(-1); } };
  registerScheduledPostsRoute({
    app,
    requireAdmin: (_req, _res, next) => next(),
    withMetricool: async (_req, res, operation) => {
      connections += 1;
      const value = await operation({ async listTools() { return { tools: [tool] }; } });
      res.json(value);
    },
    callTool: async (_client, _tool, args) => { argsUsed = args; return { content: [] }; }
  });
  const response = () => ({ statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } });

  const invalidRes = response();
  await route({ query: { ...validQuery, start: "not-a-date" } }, invalidRes);
  assert.equal(invalidRes.statusCode, 400);
  assert.equal(connections, 0);

  const okRes = response();
  await route({ query: validQuery }, okRes);
  assert.equal(connections, 1);
  assert.deepEqual(argsUsed, {
    blog_id: 98765, start: "2026-12-01", end: "2026-12-31",
    timezone: "America%2FSao_Paulo", extendedRange: true
  });
  assert.deepEqual(okRes.body.result, { content: [] });
});
