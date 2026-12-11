import test from "node:test";
import assert from "node:assert/strict";
import {
  buildReadOnlyPreview,
  extractMetricoolScheduledPosts,
  registerMetricoolBufferPreviewRoute
} from "../server/metricool-buffer-preview.js";

const samplePost = {
  uuid: "metricool-post-123",
  text: "Approved copy stays unchanged",
  publicationDate: { dateTime: "2027-01-20T09:30:00", timezone: "America/Sao_Paulo" },
  providers: [{ network: "instagram" }],
  media: ["https://media.example.test/private-token/image.jpg"]
};

const metricoolTool = {
  name: "getScheduledPosts",
  inputSchema: {
    type: "object",
    properties: { brandId: { type: "string" }, fromDate: { type: "string" }, toDate: { type: "string" }, timezone: { type: "string" } },
    required: ["brandId", "fromDate", "toDate", "timezone"]
  }
};

test("extracts scheduled posts from MCP text JSON and rejects ambiguous empty payloads", () => {
  assert.deepEqual(extractMetricoolScheduledPosts({ content: [{ type: "text", text: JSON.stringify({ posts: [samplePost] }) }] }), [samplePost]);
  assert.deepEqual(extractMetricoolScheduledPosts({ structuredContent: { posts: [] } }), []);
  assert.throws(() => extractMetricoolScheduledPosts({ content: [] }), { name: "MetricoolPreviewSchemaError" });
  assert.throws(() => extractMetricoolScheduledPosts({ content: [{ type: "text", text: "not JSON" }] }), { name: "MetricoolPreviewSchemaError" });
});

test("preview preserves exact text, local time and IANA timezone, but never exposes media URLs", () => {
  const result = buildReadOnlyPreview([samplePost], [{
    id: "buffer-channel-7", name: "A.RISE Instagram", displayName: "A.RISE", service: "instagram", type: "business", organizationId: "org-1"
  }]);
  const item = result.posts[0];
  assert.equal(result.mode, "read_only_preview");
  assert.equal(result.writeEnabled, false);
  assert.equal(item.text, samplePost.text);
  assert.deepEqual(item.publicationDate, samplePost.publicationDate);
  assert.equal(item.destinations[0].channels[0].id, "buffer-channel-7");
  assert.equal(item.media.itemCount, 1);
  assert.equal(item.media.transfer, "blocked_original_bytes_required");
  assert.ok(item.blockers.some(reason => reason.includes("original file bytes")));
  assert.ok(!JSON.stringify(result).includes("private-token"));
});

test("invalid calendar times are marked unsafe instead of treated as scheduled", () => {
  const result = buildReadOnlyPreview([{
    ...samplePost,
    publicationDate: { dateTime: "2027-02-30T09:30:00", timezone: "America/Sao_Paulo" }
  }], []);
  assert.equal(result.posts[0].scheduleValid, false);
  assert.ok(result.posts[0].blockers.some(reason => reason.includes("date or IANA timezone")));
});

test("route uses only Metricool scheduled-post reads and Buffer channel reads", async () => {
  let handler;
  let callToolCount = 0;
  let channelReadCount = 0;
  let writeCount = 0;
  const app = { get(path, _admin, fn) { assert.equal(path, "/api/metricool/buffer-preview"); handler = fn; } };
  registerMetricoolBufferPreviewRoute({
    app,
    requireAdmin: (_req, _res, next) => next(),
    withMetricool: async (_req, res, operation) => res.json(await operation({
      listTools: async () => ({ tools: [metricoolTool] })
    })),
    callTool: async ({}, tool, args) => {
      callToolCount++;
      assert.equal(tool.name, "getScheduledPosts");
      assert.equal(args.timezone, "America/Sao_Paulo");
      return { content: [{ type: "text", text: JSON.stringify({ posts: [samplePost] }) }] };
    },
    buffer: {
      channels: async () => { channelReadCount++; return { channels: [] }; },
      createPost: async () => { writeCount++; throw new Error("write must not happen"); }
    }
  });
  const response = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
  await handler({ query: { blog_id: "123", start: "2027-01-20", end: "2027-01-20", timezone: "America/Sao_Paulo" } }, response);
  assert.equal(response.statusCode, 200);
  assert.equal(response.body.posts[0].publicationDate.timezone, "America/Sao_Paulo");
  assert.equal(callToolCount, 1);
  assert.equal(channelReadCount, 1);
  assert.equal(writeCount, 0);
});
