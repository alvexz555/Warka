import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes
} from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync, chmodSync, unlinkSync } from "node:fs";
import { dirname, resolve } from "node:path";
let sharedPool;
const EMPTY_STATE = () => ({ version: 1, tokens: null, pending: null, intents: {} });

function encryptionKey(secret) {
  if (typeof secret !== "string" || Buffer.byteLength(secret, "utf8") < 32) {
    throw new Error("WARKA_ENCRYPTION_KEY precisa ter pelo menos 32 bytes.");
  }
  return createHash("sha256").update(secret, "utf8").digest();
}

function encryptState(state, key) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(state), "utf8"), cipher.final()]);
  return JSON.stringify({
    version: 1,
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    data: ciphertext.toString("base64")
  });
}

function decryptState(raw, key) {
  const envelope = JSON.parse(raw);
  if (envelope?.version !== 1 || typeof envelope.iv !== "string" || typeof envelope.tag !== "string" || typeof envelope.data !== "string") {
    throw new Error("Armazenamento Buffer inválido.");
  }
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(envelope.iv, "base64"));
  decipher.setAuthTag(Buffer.from(envelope.tag, "base64"));
  const clear = Buffer.concat([decipher.update(Buffer.from(envelope.data, "base64")), decipher.final()]);
  const state = JSON.parse(clear.toString("utf8"));
  if (state?.version !== 1 || !(state.tokens === null || typeof state.tokens === "object") || !(state.pending === null || typeof state.pending === "object") ||
      (state.intents !== undefined && (!state.intents || typeof state.intents !== "object" || Array.isArray(state.intents)))) {
    throw new Error("Estrutura do armazenamento Buffer inválida.");
  }
  // Backwards-compatible encrypted store migration; keep all fields in the same envelope.
  if (!state.intents) state.intents = {};
  return state;
}

export class EncryptedBufferFileStore {
  constructor({ filePath, secret }) {
    this.key = encryptionKey(secret);
    this.filePath = resolve(filePath);
    this.queue = Promise.resolve();
  }

  read() {
    if (!existsSync(this.filePath)) return EMPTY_STATE();
    return decryptState(readFileSync(this.filePath, "utf8"), this.key);
  }

  async acquireFileLock() {
    mkdirSync(dirname(this.filePath), { recursive: true });
    const lockPath = `${this.filePath}.lock`;
    const owner = `${process.pid}:${randomBytes(16).toString("hex")}`;
    const deadline = Date.now() + 30_000;
    while (true) {
      try {
        const fd = openSync(lockPath, "wx", 0o600);
        writeFileSync(fd, owner, "utf8");
        return () => {
          try {
            closeSync(fd);
            // Never steal/remove a lock we do not own: stale locks fail closed.
            if (readFileSync(lockPath, "utf8") === owner) unlinkSync(lockPath);
          } catch {}
        };
      } catch (error) {
        if (error?.code !== "EEXIST") throw error;
        if (Date.now() >= deadline) throw new Error("Timeout ao adquirir o lock do armazenamento Buffer.");
        await new Promise(resolve => setTimeout(resolve, 20 + Math.floor(Math.random() * 30)));
      }
    }
  }

  async update(mutator) {
    const operation = this.queue.then(async () => {
      const releaseLock = await this.acquireFileLock();
      try {
        const state = this.read();
        await mutator(state);
        const temporary = `${this.filePath}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
        writeFileSync(temporary, encryptState(state, this.key), { mode: 0o600, flag: "wx" });
        chmodSync(temporary, 0o600);
        renameSync(temporary, this.filePath);
        return state;
      } finally {
        releaseLock();
      }
    });
    this.queue = operation.catch(() => {});
    return operation;
  }
}

export class EncryptedBufferPostgresStore {
  static async create({ connectionString, secret }) {
    const key = encryptionKey(secret);
    if (!connectionString) throw new Error("DATABASE_URL não configurado.");
    const { default: pg } = await import("pg");
    const { Pool } = pg;
    if (!sharedPool) sharedPool = new Pool({ connectionString, max: 3, idleTimeoutMillis: 30_000 });
    const store = new EncryptedBufferPostgresStore(sharedPool, key);
    await store.pool.query(`
      CREATE TABLE IF NOT EXISTS warka_buffer_oauth_state (
        id SMALLINT PRIMARY KEY CHECK (id = 1),
        envelope TEXT NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await store.pool.query(
      "INSERT INTO warka_buffer_oauth_state (id, envelope, updated_at) VALUES (1, $1, NOW()) ON CONFLICT (id) DO NOTHING",
      [encryptState(EMPTY_STATE(), key)]
    );
    return store;
  }

  constructor(pool, key) {
    this.pool = pool;
    this.key = key;
  }

  async read() {
    const result = await this.pool.query("SELECT envelope FROM warka_buffer_oauth_state WHERE id = 1");
    return result.rows[0] ? decryptState(result.rows[0].envelope, this.key) : EMPTY_STATE();
  }

  async update(mutator) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await client.query("SELECT envelope FROM warka_buffer_oauth_state WHERE id = 1 FOR UPDATE");
      const state = result.rows[0] ? decryptState(result.rows[0].envelope, this.key) : EMPTY_STATE();
      await mutator(state);
      await client.query(
        `INSERT INTO warka_buffer_oauth_state (id, envelope, updated_at) VALUES (1, $1, NOW())
         ON CONFLICT (id) DO UPDATE SET envelope = EXCLUDED.envelope, updated_at = NOW()`,
        [encryptState(state, this.key)]
      );
      await client.query("COMMIT");
      return state;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }
}

export async function createBufferStore({ env = process.env } = {}) {
  const secret = env.WARKA_ENCRYPTION_KEY || "";
  if (env.DATABASE_URL) {
    return EncryptedBufferPostgresStore.create({ connectionString: env.DATABASE_URL, secret });
  }
  if (env.NODE_ENV === "production") throw new Error("DATABASE_URL é obrigatório para Buffer em produção.");
  const directory = resolve(env.DATA_DIR || "./data");
  return new EncryptedBufferFileStore({
    filePath: env.BUFFER_TOKEN_STORE_PATH || resolve(directory, "buffer-oauth.enc"),
    secret
  });
}
