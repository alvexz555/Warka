import test from "node:test";
import assert from "node:assert/strict";
import { EncryptedPostgresStore } from "../server/metricool-oauth.js";

function createFakePool() {
  const database = { envelope: null };
  return {
    database,
    async connect() {
      return {
        async query(sql, values = []) {
          const normalized = sql.trim().toUpperCase();
          if (normalized.startsWith("SELECT ENVELOPE")) {
            return { rows: database.envelope ? [{ envelope: database.envelope }] : [] };
          }
          if (normalized.startsWith("INSERT INTO WARKA_OAUTH_STATE")) {
            database.envelope = values[0];
            return { rows: [] };
          }
          return { rows: [] };
        },
        release() {}
      };
    }
  };
}

test("PostgreSQL updates merge against the latest encrypted state, not a stale provider snapshot", async () => {
  const pool = createFakePool();
  const secret = "test-encryption-key-with-at-least-32-bytes";
  const firstProviderStore = new EncryptedPostgresStore(pool, secret);
  const secondProviderStore = new EncryptedPostgresStore(pool, secret);

  await firstProviderStore.update(data => {
    data.tokens = { access_token: "test-access", refresh_token: "test-refresh" };
  });

  // This store represents another HTTP request and still has its original empty snapshot.
  await secondProviderStore.update(data => {
    data.verifier = "test-pkce-verifier";
  });

  const persisted = firstProviderStore.decrypt(pool.database.envelope);
  assert.equal(persisted.tokens.access_token, "test-access");
  assert.equal(persisted.tokens.refresh_token, "test-refresh");
  assert.equal(persisted.verifier, "test-pkce-verifier");
});
