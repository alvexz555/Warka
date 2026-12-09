import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  randomUUID
} from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, chmodSync } from "node:fs";
import { dirname, resolve } from "node:path";

const EMPTY_STATE = () => ({
  version: 1,
  clients: {},
  tokens: null,
  verifier: null,
  discovery: null,
  state: null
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

  clientInformation(ctx) {
    return ctx?.issuer ? this.store.data.clients[ctx.issuer] : undefined;
  }

  saveClientInformation(info, ctx) {
    if (!ctx?.issuer) throw new Error("O emissor OAuth não foi informado.");
    this.store.data.clients[ctx.issuer] = info;
    this.store.save();
  }

  tokens() {
    return this.store.data.tokens || undefined;
  }

  saveTokens(tokens) {
    this.store.data.tokens = tokens;
    this.store.save();
  }

  state() {
    this.store.data.state = randomUUID();
    this.store.save();
    return this.store.data.state;
  }

  saveDiscoveryState(discovery) {
    this.store.data.discovery = discovery;
    this.store.save();
  }

  discoveryState() {
    return this.store.data.discovery || undefined;
  }

  redirectToAuthorization(url) {
    this.authorizationUrl = url.toString();
  }

  saveCodeVerifier(verifier) {
    this.store.data.verifier = verifier;
    this.store.save();
  }

  codeVerifier() {
    if (!this.store.data.verifier) throw new Error("Verificador PKCE ausente.");
    return this.store.data.verifier;
  }

  clearAuthorizationState() {
    // Keep authorization-server discovery metadata for future token refreshes.
    this.store.data.state = null;
    this.store.data.verifier = null;
    this.store.save();
  }

  disconnect() {
    this.store.data.tokens = null;
    this.store.data.clients = {};
    this.store.data.state = null;
    this.store.data.verifier = null;
    this.store.data.discovery = null;
    this.store.save();
  }
}

export function createMetricoolOAuthProvider() {
  const dataDir = resolve(process.env.DATA_DIR || "./data");
  const store = new EncryptedJsonStore({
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
