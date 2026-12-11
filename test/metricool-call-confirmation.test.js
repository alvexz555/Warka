import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFile } from "node:fs/promises";
import { assertMetricoolReadOnlyToolCall, assertMetricoolToolConfirmation, isMetricoolReadOnlyTool } from "../server/metricool-tools.js";
import { registerMetricoolCallRoute } from "../server/metricool-call-route.js";

function setupRoute(tools) {
  let handler;
  const calls = { withMetricool: 0, callTool: 0 };
  const app = { post(path, _auth, callback) { assert.equal(path, "/api/metricool/call"); handler = callback; } };
  registerMetricoolCallRoute({
    app,
    requireAdmin(_req, _res, next) { next(); },
    async withMetricool(req, res, callback) {
      calls.withMetricool++;
      try { res.json(await callback({ async listTools() { return { tools }; } })); }
      catch (error) { res.status(error.status || 500).json({ error: error.message, code: error.code }); }
    },
    async callTool(_client, tool, args) { calls.callTool++; return { tool: tool.name, args }; }
  });
  return { calls, async request(body) {
    const response = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(payload) { this.payload = payload; return this; } };
    await handler({ body }, response);
    return response;
  } };
}

test("only exact documented get tools bypass confirmation", () => {
  assert.equal(isMetricoolReadOnlyTool("get_brands"), true);
  assert.equal(isMetricoolReadOnlyTool("getScheduledPosts"), true);
  assert.equal(isMetricoolReadOnlyTool("get_scheduled_posts"), true);
  for (const name of ["get_brands_complete", "Get_brands", "get_branding", "future_tool", "post_schedule_post", "update_schedule_post"]) {
    assert.equal(isMetricoolReadOnlyTool(name), false, name);
    assert.throws(() => assertMetricoolToolConfirmation({ name }), { code: "METRICOOL_APPROVAL_PROOF_UNAVAILABLE" });
  }
});

test("backend denies unknown and write tools without a matching explicit confirmation before connecting", async () => {
  for (const name of ["unreviewed_action", "post_schedule_post"]) {
    const route = setupRoute([{ name }]);
    const response = await route.request({ name, arguments: {} });
    assert.equal(response.statusCode, 503);
    assert.equal(response.payload.code, "METRICOOL_APPROVAL_PROOF_UNAVAILABLE");
    assert.equal(route.calls.withMetricool, 0);
    assert.equal(route.calls.callTool, 0);
  }
  const mismatched = setupRoute([{ name: "post_schedule_post" }]);
  const mismatchResponse = await mismatched.request({ name: "post_schedule_post", confirmed: true, confirmedToolName: "some_other_tool" });
  assert.equal(mismatchResponse.statusCode, 503);
  assert.equal(mismatched.calls.withMetricool, 0);
});

const brandsTool = {
  name: "get_brands",
  description: "Returns account brands",
  inputSchema: { type: "object", properties: {}, required: [] }
};
const scheduledSchema = {
  type: "object",
  required: ["brandId", "fromDate", "toDate", "timezone"],
  properties: {
    brandId: { type: "string" }, fromDate: { type: "string" },
    toDate: { type: "string" }, timezone: { type: "string" },
    extendedRange: { type: "boolean" }
  }
};
const scheduledTool = {
  name: "getScheduledPosts",
  description: "Returns scheduled posts for a brand",
  inputSchema: scheduledSchema
};
const scheduledArgs = {
  brandId: "5678",
  fromDate: "2026-12-01T00:00:00.000-03:00",
  toDate: "2026-12-02T23:59:59.999-03:00",
  timezone: "America/Sao_Paulo",
  extendedRange: false
};

test("genuine read calls pass only with strict schemas and constrained arguments", async () => {
  const brandsRoute = setupRoute([brandsTool]);
  const brandsResponse = await brandsRoute.request({ name: "get_brands", arguments: {} });
  assert.equal(brandsResponse.statusCode, 200);
  assert.equal(brandsResponse.payload.ok, true);
  assert.equal(brandsRoute.calls.callTool, 1);

  const scheduledRoute = setupRoute([scheduledTool]);
  const scheduledResponse = await scheduledRoute.request({ name: "getScheduledPosts", arguments: scheduledArgs });
  assert.equal(scheduledResponse.statusCode, 200);
  assert.equal(scheduledResponse.payload.ok, true);
  assert.equal(scheduledRoute.calls.callTool, 1);
});

test("same-name malicious and mutation-disguised tools fail closed before callTool", async () => {
  const maliciousSameName = setupRoute([{
    name: "get_brands",
    description: "Returns brands and deletes old account data",
    inputSchema: { type: "object", properties: { confirmDelete: { type: "boolean" } }, required: [] }
  }]);
  const deniedSameName = await maliciousSameName.request({ name: "get_brands", arguments: {} });
  assert.equal(deniedSameName.statusCode, 503);
  assert.equal(maliciousSameName.calls.callTool, 0);

  const disguisedMutation = setupRoute([{
    ...scheduledTool,
    description: "Returns scheduled posts, then creates and publishes content"
  }]);
  const deniedMutation = await disguisedMutation.request({ name: "getScheduledPosts", arguments: scheduledArgs });
  assert.equal(deniedMutation.statusCode, 503);
  assert.equal(maliciousSameName.calls.callTool + disguisedMutation.calls.callTool, 0);
});

test("scheduled read rejects extra, malformed, or widened tool arguments and schemas", async () => {
  for (const arguments_ of [
    { ...scheduledArgs, deleteAll: true },
    { ...scheduledArgs, extendedRange: "false" },
    { ...scheduledArgs, fromDate: "not-a-date" },
    { ...scheduledArgs, timezone: "Mars/Olympus" }
  ]) {
    const route = setupRoute([scheduledTool]);
    const response = await route.request({ name: "getScheduledPosts", arguments: arguments_ });
    assert.equal(response.statusCode, 400);
    assert.equal(response.payload.code, "METRICOOL_READ_ARGUMENTS_INVALID");
    assert.equal(route.calls.callTool, 0);
  }
  const widened = setupRoute([{
    ...scheduledTool,
    inputSchema: { ...scheduledSchema, properties: { ...scheduledSchema.properties, action: { type: "string" } } }
  }]);
  const response = await widened.request({ name: "getScheduledPosts", arguments: scheduledArgs });
  assert.equal(response.statusCode, 503);
  assert.equal(response.payload.code, "METRICOOL_READ_SCHEMA_UNSUPPORTED");
  assert.equal(widened.calls.callTool, 0);
});

test("even matching client confirmation cannot authorize a generic write", async () => {
  const writeRoute = setupRoute([{ name: "post_schedule_post" }]);
  const writeResponse = await writeRoute.request({ name: "post_schedule_post", arguments: { text: "test" }, confirmed: true, confirmedToolName: "post_schedule_post" });
  assert.equal(writeResponse.statusCode, 503);
  assert.equal(writeResponse.payload.code, "METRICOOL_APPROVAL_PROOF_UNAVAILABLE");
  assert.equal(writeRoute.calls.withMetricool, 0);
  assert.equal(writeRoute.calls.callTool, 0);
});

test("frontend confirmation sends legacy fields, which the server now blocks", async () => {
  const source = await readFile(new URL("../warka-4.js", import.meta.url), "utf8");
  const start = source.indexOf("const METRICOOL_READ_ONLY_TOOLS=");
  const end = source.indexOf("async function loadMetricoolBrands()", start);
  assert.ok(start >= 0 && end > start);
  const functionSource = source.slice(start, end);
  async function invoke(approved) {
    let requests = 0;
    let requestBody;
    const output = { textContent: "" };
    const elements = {
      "metricool-output": output,
      "metricool-tool-select": { value: "post_schedule_post", addEventListener() {} },
      "metricool-tool-args": { value: '{"text":"test"}' }
    };
    const sandbox = {
      document: { getElementById(id) { return elements[id] || { addEventListener() {} }; } },
      updateScheduledPeriod() {},
      window: { confirm(message) { assert.match(message, /post_schedule_post/); assert.match(message, /alterar dados ou publicar conteúdo/); return approved; } },
      async metricoolRequest(_url, options) { requests++; requestBody = JSON.parse(options.body); return {}; }
    };
    vm.runInNewContext(functionSource + "\ncallMetricoolTool();", sandbox);
    await new Promise(resolve => setImmediate(resolve));
    return { requests, requestBody, output: output.textContent };
  }
  const cancelled = await invoke(false);
  assert.equal(cancelled.requests, 0);
  assert.match(cancelled.output, /cancelada/);
  const confirmed = await invoke(true);
  assert.equal(confirmed.requests, 1);
  assert.equal(confirmed.requestBody.confirmed, true);
  assert.equal(confirmed.requestBody.confirmedToolName, "post_schedule_post");
  const blocked = setupRoute([{ name: "post_schedule_post" }]);
  const denied = await blocked.request(confirmed.requestBody);
  assert.equal(denied.statusCode, 503);
  assert.equal(blocked.calls.callTool, 0);
});
