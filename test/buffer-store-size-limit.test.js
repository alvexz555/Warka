import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EncryptedBufferFileStore } from "../server/buffer-store.js";

const secret = "test-only-buffer-encryption-secret-32-bytes";
const MAX_CLEAR_STATE_BYTES = 16 * 1024 * 1024;

test("file store rejects oversized writes without replacing the last committed state", async () => {
  const directory = mkdtempSync(join(tmpdir(), "warka-buffer-size-limit-"));
  const store = new EncryptedBufferFileStore({ filePath: join(directory, "state.enc"), secret });
  try {
    await store.update(state => { state.tokens = { access_token: "previously-committed" }; });
    const oversizedToken = "x".repeat(MAX_CLEAR_STATE_BYTES);

    await assert.rejects(
      store.update(state => { state.tokens = { access_token: oversizedToken }; }),
      { code: "ERR_BUFFER_STATE_TOO_LARGE" }
    );
    assert.deepEqual(store.read().tokens, { access_token: "previously-committed" });

    await store.update(state => { state.tokens.refresh_token = "later-valid-write"; });
    assert.deepEqual(store.read().tokens, {
      access_token: "previously-committed",
      refresh_token: "later-valid-write"
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
