import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFile } from "node:fs/promises";
import { assertMetricoolToolConfirmation, isMetricoolReadOnlyTool } from "../server/metricool-tools.js";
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
      catch (error) { res.status(error.status || 500).json({ error: error.message }); }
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

test("read tools run; even matching client confirmation cannot authorize a generic write", async () => {
  const readRoute = setupRoute([{ name: "get_brands" }]);
  const readResponse = await readRoute.request({ name: "get_brands", arguments: { brand: 1 } });
  assert.equal(readResponse.statusCode, 200);
  assert.equal(readResponse.payload.ok, true);
  assert.equal(readRoute.calls.callTool, 1);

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
