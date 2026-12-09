import test from "node:test";
import assert from "node:assert/strict";
import { evaluateOAuthFitness, describeOAuthErrorSafe } from "../server/oauth-fitness.js";

test("fitness checks identify valid redirect and stored credentials without exposing them", () => {
  const callback = "https://warka.example/api/metricool/oauth/callback";
  const result = evaluateOAuthFitness({
    env: { WARKA_PUBLIC_URL: "https://warka.example" },
    store: { data: {
      clients: { metricool: { redirect_uris: [callback] } },
      state: null, verifier: null,
      tokens: { access_token: "secret-token" },
      discovery: { authorization_endpoint: "https://auth.example" }
    } }
  });
  assert.equal(result.checks.find(x => x.id === "redirect_uri").status, "pass");
  assert.equal(result.checks.find(x => x.id === "tokens").status, "pass");
  assert.equal(JSON.stringify(result).includes("secret-token"), false);
});

test("fitness checks flag a redirect mismatch and partial PKCE transaction", () => {
  const result = evaluateOAuthFitness({
    env: { WARKA_PUBLIC_URL: "https://warka.example" },
    store: { data: {
      clients: { metricool: { redirect_uris: ["https://wrong.example/callback"] } },
      state: "pending-state", verifier: null, tokens: null
    } }
  });
  assert.equal(result.checks.find(x => x.id === "redirect_uri").status, "fail");
  assert.equal(result.checks.find(x => x.id === "pkce_state").status, "fail");
  assert.equal(result.ok, false);
});

test("safe OAuth error summary preserves OAuth rejection details without dumping the object", () => {
  const error = Object.assign(new Error("invalid grant"), {
    code: "invalid_grant", status: 400, error: "invalid_grant",
    error_description: "Code verifier mismatch", access_token: "must-not-leak"
  });
  const result = describeOAuthErrorSafe(error);
  assert.equal(result.oauthError, "invalid_grant");
  assert.equal(result.status, 400);
  assert.equal(JSON.stringify(result).includes("must-not-leak"), false);
});
