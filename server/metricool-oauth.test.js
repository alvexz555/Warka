import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EncryptedJsonStore, EncryptedPostgresStore, MetricoolOAuthProvider } from "./metricool-oauth.js";

test("OAuth credentials persist encrypted and can be reopened", async () => {
  const dir = mkdtempSync(join(tmpdir(), "warka-oauth-"));
  const filePath = join(dir, "oauth.enc");
  const secret = "test-encryption-secret-at-least-32-bytes";
  try {
    const store = new EncryptedJsonStore({ filePath, secret });
    const provider = new MetricoolOAuthProvider(store, {
      redirectUrl: "https://warka.example/api/metricool/oauth/callback"
    });
    await provider.saveTokens({ access_token: "secret-access-token", refresh_token: "secret-refresh-token" });
    await provider.saveClientInformation({ client_id: "registered-client" }, { issuer: "https://auth.example" });
    await provider.saveCodeVerifier("pkce-verifier");
    await provider.saveDiscoveryState({ issuer: "https://auth.example" });
    const raw = readFileSync(filePath, "utf8");
    assert.equal(raw.includes("secret-access-token"), false);
    assert.equal(raw.includes("secret-refresh-token"), false);

    const reopened = new EncryptedJsonStore({ filePath, secret });
    assert.equal(reopened.data.tokens.access_token, "secret-access-token");
    assert.equal(reopened.data.clients["https://auth.example"].client_id, "registered-client");
    assert.equal(reopened.data.verifier, "pkce-verifier");
    assert.equal(reopened.data.discovery.issuer, "https://auth.example");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("OAuth store rejects a wrong encryption key or tampering", () => {
  const dir = mkdtempSync(join(tmpdir(), "warka-oauth-"));
  const filePath = join(dir, "oauth.enc");
  try {
    const store = new EncryptedJsonStore({ filePath, secret: "test-encryption-secret-at-least-32-bytes" });
    store.data.tokens = { access_token: "must-not-leak" };
    store.save();
    assert.throws(() => new EncryptedJsonStore({
      filePath,
      secret: "a-different-encryption-secret-32-bytes"
    }));
    const envelope = JSON.parse(readFileSync(filePath, "utf8"));
    envelope.data = Buffer.from("tampered").toString("base64");
    writeFileSync(filePath, JSON.stringify(envelope));
    assert.throws(() => new EncryptedJsonStore({
      filePath,
      secret: "test-encryption-secret-at-least-32-bytes"
    }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("clearing the one-time callback state preserves discovery for refresh", async () => {
  const dir = mkdtempSync(join(tmpdir(), "warka-oauth-"));
  const filePath = join(dir, "oauth.enc");
  try {
    const store = new EncryptedJsonStore({ filePath, secret: "test-encryption-secret-at-least-32-bytes" });
    const provider = new MetricoolOAuthProvider(store, { redirectUrl: "https://warka.example/callback" });
    await provider.saveDiscoveryState({ issuer: "https://auth.example" });
    await provider.state();
    await provider.saveCodeVerifier("temporary-verifier");
    await provider.clearAuthorizationState();
    assert.equal(provider.store.data.state, null);
    assert.equal(provider.store.data.verifier, null);
    assert.equal((await provider.discoveryState()).issuer, "https://auth.example");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("PostgreSQL store persists only an encrypted OAuth envelope", async () => {
  let savedEnvelope;
  const fakePool = {
    async query(_sql, params) {
      savedEnvelope = params?.[0] || savedEnvelope;
      return { rows: [] };
    }
  };
  const secret = "postgres-test-encryption-secret-32-bytes";
  const store = new EncryptedPostgresStore(fakePool, secret);
  store.data.tokens = { access_token: "database-secret-token" };
  await store.save();
  assert.equal(typeof savedEnvelope, "string");
  assert.equal(savedEnvelope.includes("database-secret-token"), false);
  const reopened = new EncryptedPostgresStore(fakePool, secret);
  assert.equal(reopened.decrypt(savedEnvelope).tokens.access_token, "database-secret-token");
  assert.throws(() => new EncryptedPostgresStore(fakePool, "wrong-postgres-secret-32-bytes!").decrypt(savedEnvelope));
});
