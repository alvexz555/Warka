import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  randomUUID
} from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, chmodSync } from "node:fs";
import { dirname, resolve } from "node:path";
import pg from "pg";

const { Pool } = pg;
let sharedPool;

const EMPTY_STATE = () => ({
  version: 1,
  clients: {},
  tokens: null,
  verifier: null,
  discovery: null,
  state: null,
  lastDiagnostic: null
});

export class EncryptedJsonStore {
  constructor({ filePath, secret }) {
    if (!secret || Buffer.byteLength(secret) < 32) {
      throw new Error("WARKA_ENCRYPTION_KEY precisa ter pelo menos 32 bytes.");
    }
    this.filePath = resolve(filePath);
    this.key = createHash("sha256").update(secret, "utf8").digest();
    this.data = this.read();
  }

  read() {
    if (!existsSync(this.filePath)) return EMPTY_STATE();
    const envelope = JSON.parse(readFileSync(this.filePath, "utf8"));
    if (envelope.version !== 1) throw new Error("Versão do armazenamento OAuth incompatível.");
    const decipher = createDecipheriv(
      "aes-256-gcm",
      this.key,
      Buffer.from(envelope.iv, "base64")
    );
    decipher.setAuthTag(Buffer.from(envelope.tag, "base64"));
    const plain = Buffer.concat([
      decipher.update(Buffer.from(envelope.data, "base64")),
      decipher.final()
    ]);
    const parsed = JSON.parse(plain.toString("utf8"));
    if (parsed.version !== 1 || typeof parsed.clients !== "object") {
      throw new Error("Armazenamento OAuth inválido.");
    }
    return parsed;
  }

  async update(mutator) {
    // Reload before each mutation so separate provider instances do not write stale snapshots.
    this.data = this.read();
    await mutator(this.data);
    this.save();
    return this.data;
  }

  save() {
    mkdirSync(dirname(this.filePath), { recursive: true });
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    const encrypted = Buffer.concat([
      cipher.update(JSON.stringify(this.data), "utf8"),
      cipher.final()
    ]);
    const envelope = JSON.stringify({
      version: 1,
      iv: iv.toString("base64"),
      tag: cipher.getAuthTag().toString("base64"),
      data: encrypted.toString("base64")
    });
    const temporary = this.filePath + ".tmp";
    writeFileSync(temporary, envelope, { mode: 0o600 });
    chmodSync(temporary, 0o600);
    renameSync(temporary, this.filePath);
  }
}

export class EncryptedPostgresStore {
  static async create({ connectionString, secret }) {
    if (!secret || Buffer.byteLength(secret) < 32) throw new Error("WARKA_ENCRYPTION_KEY precisa ter pelo menos 32 bytes.");
    if (!connectionString) throw new Error("DATABASE_URL não configurado.");
    if (!sharedPool) sharedPool = new Pool({ connectionString, max: 3, idleTimeoutMillis: 30_000 });
    const store = new EncryptedPostgresStore(sharedPool, secret);
    await store.pool.query(`
      CREATE TABLE IF NOT EXISTS warka_oauth_state (
        id SMALLINT PRIMARY KEY CHECK (id = 1),
        envelope TEXT NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    // Ensure the singleton row exists before transactions use SELECT FOR UPDATE.
    // A missing row cannot be locked, so concurrent first writes could otherwise race.
    await store.pool.query(
      "INSERT INTO warka_oauth_state (id, envelope, updated_at) VALUES (1, $1, NOW()) ON CONFLICT (id) DO NOTHING",
      [store.encrypt(EMPTY_STATE())]
    );
    const result = await store.pool.query("SELECT envelope FROM warka_oauth_state WHERE id = 1");
    store.data = result.rows[0] ? store.decrypt(result.rows[0].envelope) : EMPTY_STATE();
    return store;
  }
  constructor(pool, secret) {
    this.pool = pool;
    this.key = createHash("sha256").update(secret, "utf8").digest();
    this.data = EMPTY_STATE();
  }
  encrypt(data = this.data) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(data), "utf8"), cipher.final()]);
    return JSON.stringify({ version: 1, iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), data: encrypted.toString("base64") });
  }
  decrypt(raw) {
    const envelope = JSON.parse(raw);
    if (envelope.version !== 1) throw new Error("Versão do armazenamento OAuth incompatível.");
    const decipher = createDecipheriv("aes-256-gcm", this.key, Buffer.from(envelope.iv, "base64"));
    decipher.setAuthTag(Buffer.from(envelope.tag, "base64"));
    const plain = Buffer.concat([decipher.update(Buffer.from(envelope.data, "base64")), decipher.final()]);
    const parsed = JSON.parse(plain.toString("utf8"));
    if (parsed.version !== 1 || typeof parsed.clients !== "object") throw new Error("Armazenamento OAuth inválido.");
    return parsed;
  }
  async update(mutator) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await client.query(
        "SELECT envelope FROM warka_oauth_state WHERE id = 1 FOR UPDATE"
      );
      const latest = result.rows[0] ? this.decrypt(result.rows[0].envelope) : EMPTY_STATE();
      await mutator(latest);
      const envelope = this.encrypt(latest);
      await client.query(
        `INSERT INTO warka_oauth_state (id, envelope, updated_at) VALUES (1, $1, NOW())
         ON CONFLICT (id) DO UPDATE SET envelope = EXCLUDED.envelope, updated_at = NOW()`,
        [envelope]
      );
      await client.query("COMMIT");
      this.data = latest;
      return this.data;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  // Kept for compatibility. OAuth provider writes use update() to avoid stale snapshots.
  async save() {
    return this.update(latest => {
      Object.assign(latest, this.data);
    });
  }
}

export class MetricoolOAuthProvider {
  constructor(store, { redirectUrl, clientName = "Warka A.RISE" }) {
    this.store = store;
    this.redirectUrl = redirectUrl;
    this.clientMetadata = {
      client_name: clientName,
      redirect_uris: [redirectUrl],
      application_type: "web",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none"
    };
    this.authorizationUrl = null;
  }

  async clientInformation(ctx) {
    // This provider is dedicated to one configured Metricool MCP server.
    // The SDK may omit ctx.issuer in some OAuth discovery/registration paths,
    // so keep a single-server fallback while preserving issuer-keyed entries
    // whenever the SDK supplies the issuer.
    if (ctx?.issuer) {
      return this.store.data.clients[ctx.issuer] || this.store.data.clients.__metricool__;
    }
    return this.store.data.clients.__metricool__ || Object.values(this.store.data.clients)[0];
  }

  async saveClientInformation(info, ctx) {
    // A single OAuth client store is safe here because this provider is only
    // ever used with METRICOOL_MCP_URL (the Metricool authorization server).
    const key = ctx?.issuer || "__metricool__";
    await this.store.update(data => { data.clients[key] = info; });
  }

  async tokens() {
    return this.store.data.tokens || undefined;
  }

  async saveTokens(tokens) {
    await this.store.update(data => { data.tokens = tokens; });
  }

  async state() {
    const nextState = randomUUID();
    await this.store.update(data => { data.state = nextState; });
    return nextState;
  }

  async saveDiscoveryState(discovery) {
    await this.store.update(data => { data.discovery = discovery; });
  }

  async discoveryState() {
    return this.store.data.discovery || undefined;
  }

  redirectToAuthorization(url) {
    this.authorizationUrl = url.toString();
  }

  async saveCodeVerifier(verifier) {
    await this.store.update(data => { data.verifier = verifier; });
  }

  async codeVerifier() {
    if (!this.store.data.verifier) throw new Error("Verificador PKCE ausente.");
    return this.store.data.verifier;
  }

  async clearAuthorizationState() {
    // Keep authorization-server discovery metadata for future token refreshes.
    await this.store.update(data => {
      data.state = null;
      data.verifier = null;
    });
  }

  async disconnect() {
    await this.store.update(data => {
      data.tokens = null;
      data.clients = {};
      data.state = null;
      data.verifier = null;
      data.discovery = null;
    });
  }
}

export async function createMetricoolOAuthProvider() {
  const dataDir = resolve(process.env.DATA_DIR || "./data");
  const store = process.env.DATABASE_URL
    ? await EncryptedPostgresStore.create({ connectionString: process.env.DATABASE_URL, secret: process.env.WARKA_ENCRYPTION_KEY })
    : new EncryptedJsonStore({
        filePath: resolve(dataDir, "metricool-oauth.enc"),
        secret: process.env.WARKA_ENCRYPTION_KEY
      });
  const publicUrl = (process.env.WARKA_PUBLIC_URL || "").replace(/\/$/, "");
  let parsedPublicUrl;
  try {
    parsedPublicUrl = new URL(publicUrl);
  } catch {
    throw new Error("WARKA_PUBLIC_URL precisa ser uma URL HTTPS pública.");
  }
  if (parsedPublicUrl.protocol !== "https:" || parsedPublicUrl.pathname !== "/" || parsedPublicUrl.search || parsedPublicUrl.hash) {
    throw new Error("WARKA_PUBLIC_URL deve conter somente a origem HTTPS, sem caminho, query ou fragmento.");
  }
  return new MetricoolOAuthProvider(store, {
    redirectUrl: parsedPublicUrl.origin + "/api/metricool/oauth/callback"
  });
}
