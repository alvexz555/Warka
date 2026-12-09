import test from "node:test";
import assert from "node:assert/strict";
import { extractMcpError, findBrandsTool, requiredToolArguments } from "../server/metricool-tools.js";

test("MCP tool errors are detected and their text is extracted", () => {
  assert.equal(extractMcpError({ isError: false, content: [{ type: "text", text: "ok" }] }), null);
  assert.equal(extractMcpError({ isError: true, content: [{ type: "text", text: "Invalid blogId" }] }), "Invalid blogId");
  assert.match(extractMcpError({ isError: true, content: [] }), /marcou a operação como falha/);
});

test("brand discovery prefers an explicit get/list brands tool", () => {
  const tools = [
    { name: "update_brand_settings", description: "Update a brand" },
    { name: "get_brands", description: "Return account brands" }
  ];
  assert.equal(findBrandsTool(tools).name, "get_brands");
  assert.equal(findBrandsTool([{ name: "update_brand_settings", description: "Update a brand" }]), null);
  assert.equal(findBrandsTool([]), null);
});

test("required arguments are read from the MCP input schema", () => {
  assert.deepEqual(requiredToolArguments({
    inputSchema: { type: "object", required: ["blogId", "start"], properties: {} }
  }), ["blogId", "start"]);
  assert.deepEqual(requiredToolArguments({ name: "get_brands" }), []);
});
