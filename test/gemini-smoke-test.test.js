import test from "node:test";
import assert from "node:assert/strict";
import { createGeminiStartupSmokeTest } from "../server/gemini-smoke.js";

const NOW = Date.parse("2026-12-11T12:00:00.000Z");
const VALID_EXPIRY = "2026-12-11T12:04:00.000Z";

test("is disabled by default and does not call Gemini", async () => {
  let calls = 0;
  const lines = [];
  const run = createGeminiStartupSmokeTest({
    generate: async () => { calls += 1; },
    logger: { log: line => lines.push(line) },
    now: () => NOW
  });

  assert.equal(await run(), false);
  assert.equal(calls, 0);
  assert.deepEqual(lines, []);
});

test("skips expired, malformed, and more-than-five-minute expiry values", async () => {
  for (const expiresAt of [
    "2026-12-11T11:59:59.999Z",
    "not-a-timestamp",
    "2026-12-11T12:05:00.001Z",
    ""
  ]) {
    let calls = 0;
    const run = createGeminiStartupSmokeTest({
      expiresAt,
      generate: async () => { calls += 1; },
      logger: { log: () => assert.fail("skipped checks must not log") },
      now: () => NOW
    });
    assert.equal(await run(), false, `expiry should be rejected: ${expiresAt}`);
    assert.equal(calls, 0);
  }
});

test("runs one fixed prompt once, discards generated content, and logs only safe success", async () => {
  const calls = [];
  const lines = [];
  const privateOutput = "private generated answer; api-key-secret";
  const run = createGeminiStartupSmokeTest({
    expiresAt: VALID_EXPIRY,
    generate: async prompt => {
      calls.push(prompt);
      return { text: privateOutput, interactionId: "private-id" };
    },
    logger: { log: line => lines.push(line) },
    now: () => NOW
  });

  assert.equal(await run(), true);
  assert.equal(await run(), false);
  assert.deepEqual(calls, ["Responda apenas com: OK."]);
  assert.deepEqual(lines, ["[warka-gemini-smoke] success status=200"]);
  assert.doesNotMatch(lines.join("\n"), /private|secret|prompt|interaction/i);
});

test("logs a fixed failure line with only safe status and allowlisted provider code", async () => {
  const lines = [];
  const run = createGeminiStartupSmokeTest({
    expiresAt: VALID_EXPIRY,
    generate: async () => {
      const error = new Error("private prompt, raw provider body, api-key-secret");
      error.status = 503;
      error.providerCode = "UNAVAILABLE";
      error.response = { body: "must never be logged" };
      throw error;
    },
    logger: { log: line => lines.push(line) },
    now: () => NOW
  });

  assert.equal(await run(), true);
  assert.deepEqual(lines, ["[warka-gemini-smoke] failure status=503 provider_code=UNAVAILABLE"]);
  assert.doesNotMatch(lines.join("\n"), /private|raw|secret|body|prompt/i);
});

test("filters arbitrary status and provider-code values from failures", async () => {
  const lines = [];
  const run = createGeminiStartupSmokeTest({
    expiresAt: VALID_EXPIRY,
    generate: async () => {
      const error = new Error("do not log this");
      error.status = "api-key-secret";
      error.providerCode = "UNRECOGNIZED_SECRET_CODE";
      throw error;
    },
    logger: { log: line => lines.push(line) },
    now: () => NOW
  });

  await run();
  assert.deepEqual(lines, ["[warka-gemini-smoke] failure status=unknown provider_code=none"]);
});
