import test from "node:test";
import assert from "node:assert/strict";
import {
  callMetricoolTool,
  findScheduledPostsTool,
  scheduledPostsDateRange,
  validateScheduledPostsQuery
} from "../server/metricool-tools.js";
import {
  fetchScheduledPosts,
  registerScheduledPostsRoute
} from "../server/metricool-scheduled-posts.js";

const currentSchema = {
  type: "object",
  required: ["brandId", "fromDate", "toDate", "timezone"],
  properties: {
    brandId: { type: "string" }, fromDate: { type: "string" },
    toDate: { type: "string" }, timezone: { type: "string" },
    extendedRange: { type: "boolean" }
  }
};
const legacySchema = {
  type: "object",
  required: ["blog_id", "start", "end", "timezone"],
  properties: {
    blog_id: { type: "integer", minimum: 1 }, start: { type: "string" },
    end: { type: "string" }, timezone: { type: "string" },
    extendedRange: { type: "boolean" }
  }
};
const currentTool = { name: "getScheduledPosts", inputSchema: currentSchema };
const legacyTool = { name: "get_scheduled_posts", inputSchema: legacySchema };
const validQuery = {
  blog_id: "98765", start: "2026-12-01", end: "2026-12-31",
  timezone: "America/Sao_Paulo", extendedRange: "true"
};

const expectedSaoPaulo = {
  fromDate: "2026-12-01T00:00:00.000-03:00",
  toDate: "2026-12-31T23:59:59.999-03:00"
};

test("discovers the exact current read-only API and rejects incompatible schemas/names", () => {
  assert.equal(findScheduledPostsTool([
    { name: "updateScheduledPosts", inputSchema: currentSchema },
    { name: "getScheduledPosts", inputSchema: { ...currentSchema, properties: { ...currentSchema.properties, brandId: { type: "integer" } } } },
    { ...currentTool, name: "getScheduledPostsOther" }, currentTool
  ]), currentTool);
  assert.equal(findScheduledPostsTool([{ ...currentTool, inputSchema: { ...currentSchema, properties: { ...currentSchema.properties, fromDate: undefined } } }]), null);
  assert.equal(findScheduledPostsTool([{ ...legacyTool, name: "post_scheduled_content" }]), null);
  assert.equal(findScheduledPostsTool([]), null);
});

test("prefers current tool and accepts only a schema-compatible legacy fallback", () => {
  assert.equal(findScheduledPostsTool([legacyTool, currentTool]), currentTool);
  assert.equal(findScheduledPostsTool([legacyTool]), legacyTool);
  assert.equal(findScheduledPostsTool([{ ...legacyTool, inputSchema: { ...legacySchema, properties: { ...legacySchema.properties, blog_id: { type: "string" } } } }]), null);
});

test("validates dates, IANA timezone, brand id, and optional extendedRange", () => {
  assert.deepEqual(validateScheduledPostsQuery(validQuery).value, {
    brandId: "98765", start: "2026-12-01", end: "2026-12-31",
    timezone: "America/Sao_Paulo", extendedRange: true
  });
  assert.equal(validateScheduledPostsQuery({ ...validQuery, blog_id: "9007199254740991" }).value.brandId, "9007199254740991");
  assert.equal(validateScheduledPostsQuery({ ...validQuery, extendedRange: "false" }).value.extendedRange, false);
  assert.equal(validateScheduledPostsQuery(Object.fromEntries(Object.entries(validQuery).filter(([key]) => key !== "extendedRange"))).value.extendedRange, false);
  for (const query of [
    { ...validQuery, start: "2026-02-30" }, { ...validQuery, start: "2026-12-31", end: "2026-12-01" },
    { ...validQuery, timezone: "Mars/Olympus" }, { ...validQuery, timezone: "America%2FSao_Paulo" },
    { ...validQuery, extendedRange: "yes" }, { ...validQuery, unexpected: "x" },
    { ...validQuery, blog_id: "0" }, { ...validQuery, blog_id: "-1" },
    { ...validQuery, blog_id: "1.5" }, { ...validQuery, blog_id: "1e3" },
    { ...validQuery, blog_id: ["1", "2"] }
  ]) assert.ok(validateScheduledPostsQuery(query).error, JSON.stringify(query));
});

test("builds offset-bearing local-day boundaries across DST and IANA zones", () => {
  assert.deepEqual(scheduledPostsDateRange("2026-03-08", "2026-03-08", "America/New_York"), {
    fromDate: "2026-03-08T00:00:00.000-05:00", toDate: "2026-03-08T23:59:59.999-04:00"
  });
  assert.deepEqual(scheduledPostsDateRange("2026-11-01", "2026-11-01", "America/New_York"), {
    fromDate: "2026-11-01T00:00:00.000-04:00", toDate: "2026-11-01T23:59:59.999-05:00"
  });
  assert.deepEqual(scheduledPostsDateRange("2026-03-29", "2026-03-29", "Europe/Berlin"), {
    fromDate: "2026-03-29T00:00:00.000+01:00", toDate: "2026-03-29T23:59:59.999+02:00"
  });
  assert.deepEqual(scheduledPostsDateRange("2026-02-01", "2026-02-01", "America/Sao_Paulo"), {
    fromDate: "2026-02-01T00:00:00.000-03:00", toDate: "2026-02-01T23:59:59.999-03:00"
  });
});

test("calls documented read-only tool with exact documented keys and unencoded timezone", async () => {
  let invocation;
  const emptyResult = { content: [{ type: "text", text: "[]" }] };
  const response = await fetchScheduledPosts(
    { async listTools() { return { tools: [currentTool] }; } },
    validateScheduledPostsQuery(validQuery).value,
    async (...args) => { invocation = args; return emptyResult; }
  );
  assert.deepEqual(invocation[1], currentTool);
  assert.deepEqual(invocation[2], {
    brandId: "98765", ...expectedSaoPaulo, timezone: "America/Sao_Paulo", extendedRange: true
  });
  assert.deepEqual(response, { ok: true, tool: "getScheduledPosts", result: emptyResult });
});

test("supports documented legacy date and encoded timezone arguments", async () => {
  let args;
  const result = await fetchScheduledPosts(
    { async listTools() { return { tools: [legacyTool] }; } },
    validateScheduledPostsQuery(validQuery).value,
    async (_client, _tool, toolArgs) => { args = toolArgs; return { content: [] }; }
  );
  assert.deepEqual(args, {
    blog_id: 98765, start: "2026-12-01", end: "2026-12-31",
    timezone: "America%2FSao_Paulo", extendedRange: true
  });
  assert.equal(result.tool, "get_scheduled_posts");
});

test("omits false extendedRange because the argument is optional", async () => {
  let args;
  const query = { ...validQuery };
  delete query.extendedRange;
  await fetchScheduledPosts(
    { async listTools() { return { tools: [currentTool] }; } }, validateScheduledPostsQuery(query).value,
    async (_client, _tool, toolArgs) => { args = toolArgs; return { content: [] }; }
  );
  assert.equal(Object.hasOwn(args, "extendedRange"), false);
});

test("treats textual MCP failures and MCP tool errors as errors", async () => {
  await assert.rejects(fetchScheduledPosts(
    { async listTools() { return { tools: [currentTool] }; } }, validateScheduledPostsQuery(validQuery).value,
    async () => ({ content: [{ type: "text", text: "Failed to get scheduled posts" }] })
  ), error => error.name === "MetricoolToolExecutionError" &&
    error.message === "Failed to get scheduled posts" && error.toolArguments.brandId === "98765");

  await assert.rejects(fetchScheduledPosts(
    { async listTools() { return { tools: [currentTool] }; } }, validateScheduledPostsQuery(validQuery).value,
    (client, discoveredTool, args) => callMetricoolTool({
      async callTool(request) {
        assert.equal(request.name, discoveredTool.name);
        assert.deepEqual(request.arguments, args);
        return { isError: true, content: [{ type: "text", text: "Invalid brandId" }] };
      }
    }, discoveredTool, args)
  ), error => error.name === "MetricoolToolExecutionError" && error.message === "Invalid brandId" &&
    error.toolName === "getScheduledPosts" && error.toolArguments.brandId === "98765");
});

test("fails closed when no compatible read tool exists and propagates MCP errors", async () => {
  const client = { async listTools() { return { tools: [{ name: "post_scheduled_content", inputSchema: currentSchema }] }; } };
  await assert.rejects(fetchScheduledPosts(client, validateScheduledPostsQuery(validQuery).value, async () => {}), error =>
    error.name === "MetricoolToolExecutionError" && /schema compatível/.test(error.message));
  await assert.rejects(fetchScheduledPosts(
    { async listTools() { return { tools: [currentTool] }; } }, validateScheduledPostsQuery(validQuery).value,
    async () => { throw new Error("Metricool unavailable"); }
  ), /Metricool unavailable/);
});

test("route validates requests before connection and invokes the read operation", async () => {
  let route;
  let connections = 0;
  let argsUsed;
  const app = { get(path, ...handlers) { assert.equal(path, "/api/metricool/scheduled-posts"); route = handlers.at(-1); } };
  registerScheduledPostsRoute({
    app, requireAdmin: (_req, _res, next) => next(),
    withMetricool: async (_req, res, operation) => {
      connections += 1;
      const value = await operation({ async listTools() { return { tools: [currentTool] }; } });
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
    brandId: "98765", ...expectedSaoPaulo, timezone: "America/Sao_Paulo", extendedRange: true
  });
  assert.deepEqual(okRes.body.result, { content: [] });
});
