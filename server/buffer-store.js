import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes
} from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync, chmodSync, unlinkSync } from "node:fs";
import { dirname, resolve } from "node:path";
let sharedPool;
// Only these server-owned implementations qualify for provider verification.
// A caller-supplied atomicUpdate method is not evidence that it is atomic.
const VERIFIED_ATOMIC_STORES = new WeakSet();
const POSTGRES_CONSTRUCTION_TOKEN = Symbol("server postgres store constructor");
const EMPTY_STATE = () => ({ version: 1, tokens: null, pending: null, intents: {} });
const MAX_CLEAR_STATE_BYTES = 16 * 1024 * 1024;

export function supportsVerifiedAtomicUpdates(store) {
  if (!VERIFIED_ATOMIC_STORES.has(store)) return false;
  const prototype = Object.getPrototypeOf(store);
  const requiredMethods = prototype === EncryptedBufferFileStore.prototype
    ? ["readWithGeneration", "atomicUpdate", "update", "acquireFileLock"]
    : prototype === EncryptedBufferPostgresStore.prototype
      ? ["readWithGeneration", "atomicUpdate", "update"]
      : null;
  return requiredMethods !== null && requiredMethods.every(name => !Object.hasOwn(store, name));
}

function encryptionKey(secret) {
  if (typeof secret !== "string" || Buffer.byteLength(secret, "utf8") < 32) {
    throw new Error("WARKA_ENCRYPTION_KEY precisa ter pelo menos 32 bytes.");
  }
  return createHash("sha256").update(secret, "utf8").digest();
}

function generationAAD(generation) {
  return Buffer.from(`warka-buffer-store-v1:generation:${generation}`, "utf8");
}

function encryptState(state, key, generation = 0) {
  const serialized = JSON.stringify(state);
  if (typeof serialized !== "string" || Buffer.byteLength(serialized, "utf8") > MAX_CLEAR_STATE_BYTES) {
    const error = new Error("Armazenamento Buffer excedeu o limite de 16 MiB; gravação bloqueada.");
    error.code = "ERR_BUFFER_STATE_TOO_LARGE";
    throw error;
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(generationAAD(generation));
  const ciphertext = Buffer.concat([cipher.update(serialized, "utf8"), cipher.final()]);
  return JSON.stringify({
    version: 1,
    // Store generation is envelope metadata, not mutable request/state data.
    generation,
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
  const generation = envelope.generation === undefined ? 0 : envelope.generation;
  if (!Number.isSafeInteger(generation) || generation < 0) throw new Error("Geração do armazenamento Buffer inválida.");
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(envelope.iv, "base64"));
  if (envelope.generation !== undefined) decipher.setAAD(generationAAD(generation));
  decipher.setAuthTag(Buffer.from(envelope.tag, "base64"));
  const clear = Buffer.concat([decipher.update(Buffer.from(envelope.data, "base64")), decipher.final()]);
  const state = JSON.parse(clear.toString("utf8"));
  if (state?.version !== 1 || !(state.tokens === null || typeof state.tokens === "object") || !(state.pending === null || typeof state.pending === "object") ||
      (state.intents !== undefined && (!state.intents || typeof state.intents !== "object" || Array.isArray(state.intents)))) {
    throw new Error("Estrutura do armazenamento Buffer inválida.");
  }
  // Backwards-compatible encrypted store migration; keep all fields in the same envelope.
  if (!state.intents) state.intents = {};
  return { state, generation };
}

function nextGeneration(generation) {
  if (!Number.isSafeInteger(generation) || generation < 0 || generation === Number.MAX_SAFE_INTEGER) {
    const error = new Error("Geração do armazenamento Buffer inválida ou esgotada; gravação bloqueada.");
    error.code = "ERR_BUFFER_STORE_GENERATION_INVALID";
    throw error;
  }
  return generation + 1;
}

function assertExpectedGeneration(actual, expected) {
  if (expected !== undefined && (!Number.isSafeInteger(expected) || expected < 0 || actual !== expected)) {
    const error = new Error("O armazenamento mudou durante a verificação; gravação bloqueada.");
    error.code = "ERR_BUFFER_STORE_GENERATION_CHANGED";
    throw error;
  }
}

export class EncryptedBufferFileStore {
  constructor({ filePath, secret }) {
    this.key = encryptionKey(secret);
    this.filePath = resolve(filePath);
    this.queue = Promise.resolve();
    VERIFIED_ATOMIC_STORES.add(this);
  }

  readWithGeneration() {
    if (!existsSync(this.filePath)) return { state: EMPTY_STATE(), generation: 0 };
    return decryptState(readFileSync(this.filePath, "utf8"), this.key);
  }

  read() {
    return this.readWithGeneration().state;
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

  atomicUpdate(mutator, options) {
    // The expected envelope generation is checked under the same lock as commit.
    return this.update(mutator, options);
  }

  async update(mutator, { expectedGeneration } = {}) {
    const operation = this.queue.then(async () => {
      const releaseLock = await this.acquireFileLock();
      let temporary;
      try {
        const stored = this.readWithGeneration();
        assertExpectedGeneration(stored.generation, expectedGeneration);
        const state = stored.state;
        await mutator(state);
        const generation = nextGeneration(stored.generation);
        temporary = `${this.filePath}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
        writeFileSync(temporary, encryptState(state, this.key, generation), { mode: 0o600, flag: "wx" });
        chmodSync(temporary, 0o600);
        renameSync(temporary, this.filePath);
        return state;
      } finally {
        if (temporary) {
          try { unlinkSync(temporary); } catch {}
        }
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
    const store = new EncryptedBufferPostgresStore(sharedPool, key, POSTGRES_CONSTRUCTION_TOKEN);
    await store.pool.query(`
      CREATE TABLE IF NOT EXISTS warka_buffer_oauth_state (
        id SMALLINT PRIMARY KEY CHECK (id = 1),
        envelope TEXT NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await store.pool.query(
      "INSERT INTO warka_buffer_oauth_state (id, envelope, updated_at) VALUES (1, $1, NOW()) ON CONFLICT (id) DO NOTHING",
      [encryptState(EMPTY_STATE(), key, 0)]
    );
    return store;
  }

  constructor(pool, key, constructionToken) {
    if (constructionToken !== POSTGRES_CONSTRUCTION_TOKEN) {
      throw new TypeError("O store Postgres deve ser criado por EncryptedBufferPostgresStore.create().");
    }
    this.pool = pool;
    this.key = key;
    VERIFIED_ATOMIC_STORES.add(this);
  }

  async readWithGeneration() {
    const result = await this.pool.query("SELECT envelope FROM warka_buffer_oauth_state WHERE id = 1");
    return result.rows[0] ? decryptState(result.rows[0].envelope, this.key) : { state: EMPTY_STATE(), generation: 0 };
  }

  async read() {
    return (await this.readWithGeneration()).state;
  }

  atomicUpdate(mutator, options) {
    // The expected envelope generation is checked under the row lock.
    return this.update(mutator, options);
  }

  async update(mutator, { expectedGeneration } = {}) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await client.query("SELECT envelope FROM warka_buffer_oauth_state WHERE id = 1 FOR UPDATE");
      const stored = result.rows[0] ? decryptState(result.rows[0].envelope, this.key) : { state: EMPTY_STATE(), generation: 0 };
      assertExpectedGeneration(stored.generation, expectedGeneration);
      const state = stored.state;
      await mutator(state);
      const generation = nextGeneration(stored.generation);
      await client.query(
        `INSERT INTO warka_buffer_oauth_state (id, envelope, updated_at) VALUES (1, $1, NOW())
         ON CONFLICT (id) DO UPDATE SET envelope = EXCLUDED.envelope, updated_at = NOW()`,
        [encryptState(state, this.key, generation)]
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
