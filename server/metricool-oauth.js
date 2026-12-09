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
    const result = await store.pool.query("SELECT envelope FROM warka_oauth_state WHERE id = 1");
    store.data = result.rows[0] ? store.decrypt(result.rows[0].envelope) : EMPTY_STATE();
    return store;
  }
  constructor(pool, secret) {
    this.pool = pool;
    this.key = createHash("sha256").update(secret, "utf8").digest();
    this.data = EMPTY_STATE();
  }
  encrypt() {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(this.data), "utf8"), cipher.final()]);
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
  async save() {
    await this.pool.query(
      `INSERT INTO warka_oauth_state (id, envelope, updated_at) VALUES (1, $1, NOW())
       ON CONFLICT (id) DO UPDATE SET envelope = EXCLUDED.envelope, updated_at = NOW()`,
      [this.encrypt()]
    );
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
    this.store.data.clients[key] = info;
    await this.store.save();
  }

  async tokens() {
    return this.store.data.tokens || undefined;
  }

  async saveTokens(tokens) {
    this.store.data.tokens = tokens;
    await this.store.save();
  }

  async state() {
    this.store.data.state = randomUUID();
    await this.store.save();
    return this.store.data.state;
  }

  async saveDiscoveryState(discovery) {
    this.store.data.discovery = discovery;
    await this.store.save();
  }

  async discoveryState() {
    return this.store.data.discovery || undefined;
  }

  redirectToAuthorization(url) {
    this.authorizationUrl = url.toString();
  }

  async saveCodeVerifier(verifier) {
    this.store.data.verifier = verifier;
    await this.store.save();
  }

  async codeVerifier() {
    if (!this.store.data.verifier) throw new Error("Verificador PKCE ausente.");
    return this.store.data.verifier;
  }

  async clearAuthorizationState() {
    // Keep authorization-server discovery metadata for future token refreshes.
    this.store.data.state = null;
    this.store.data.verifier = null;
    await this.store.save();
  }

  async disconnect() {
    this.store.data.tokens = null;
    this.store.data.clients = {};
    this.store.data.state = null;
    this.store.data.verifier = null;
    this.store.data.discovery = null;
    await this.store.save();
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
