import test from "node:test";
import assert from "node:assert/strict";
import { finishMetricoolAuthorization } from "../server/oauth-callback.js";

test("sends only the OAuth code to the MCP SDK", async () => {
  let received;
  const transport = { async finishAuth(code) { received = code; } };
  await finishMetricoolAuthorization(transport, "code-value-123");
  assert.equal(received, "code-value-123");
  assert.equal(typeof received, "string");
});

test("rejects missing, empty, and repeated OAuth codes", async () => {
  let calls = 0;
  const transport = { async finishAuth() { calls++; } };
  for (const code of [undefined, "", " ", ["a", "b"], new URLSearchParams("code=a&state=b")]) {
    await assert.rejects(finishMetricoolAuthorization(transport, code), TypeError);
  }
  assert.equal(calls, 0);
});
