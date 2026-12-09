import test from "node:test";
import assert from "node:assert/strict";
import { EncryptedPostgresStore } from "../server/metricool-oauth.js";

function createFakePool() {
  const database = { envelope: null };
  let lockTail = Promise.resolve();
  return {
    database,
    async connect() {
      let releaseLock;
      return {
        async query(sql, values = []) {
          const normalized = sql.trim().toUpperCase();
          if (normalized.startsWith("SELECT ENVELOPE")) {
            const previous = lockTail;
            lockTail = new Promise(resolve => { releaseLock = resolve; });
            await previous;
            return { rows: database.envelope ? [{ envelope: database.envelope }] : [] };
          }
          if (normalized.startsWith("INSERT INTO WARKA_OAUTH_STATE")) {
            database.envelope = values[0];
            return { rows: [] };
          }
          if (normalized.startsWith("COMMIT") || normalized.startsWith("ROLLBACK")) {
            releaseLock?.();
            releaseLock = null;
          }
          return { rows: [] };
        },
        release() { releaseLock?.(); }
      };
    }
  };
}

test("PostgreSQL updates merge against the latest encrypted state, not a stale provider snapshot", async () => {
  const pool = createFakePool();
  const secret = "test-encryption-key-with-at-least-32-bytes";
  const firstProviderStore = new EncryptedPostgresStore(pool, secret);
  const secondProviderStore = new EncryptedPostgresStore(pool, secret);

  // Both provider instances start with empty in-memory snapshots and write concurrently.
  await Promise.all([
    firstProviderStore.update(data => {
      data.tokens = { access_token: "test-access", refresh_token: "test-refresh" };
    }),
    secondProviderStore.update(data => {
      data.verifier = "test-pkce-verifier";
    })
  ]);

  const persisted = firstProviderStore.decrypt(pool.database.envelope);
  assert.equal(persisted.tokens.access_token, "test-access");
  assert.equal(persisted.tokens.refresh_token, "test-refresh");
  assert.equal(persisted.verifier, "test-pkce-verifier");
});
