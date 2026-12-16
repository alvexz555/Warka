import "dotenv/config";
import express from "express";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import cors from "cors";
import { timingSafeEqual } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createMetricoolOAuthProvider } from "./metricool-oauth.js";
import { createMetricoolSessionManager } from "./metricool-session.js";
import { evaluateOAuthFitness, describeOAuthErrorSafe } from "./oauth-fitness.js";
import { callMetricoolTool, findBrandsTool, requiredToolArguments, hasOAuthCredentials } from "./metricool-tools.js";
import { registerMetricoolCallRoute } from "./metricool-call-route.js";
import { registerOAuthRoutes } from "./oauth-routes.js";
import { registerScheduledPostsRoute } from "./metricool-scheduled-posts.js";
import { createGeminiService } from "./gemini.js";
import { registerGeminiRoutes } from "./gemini-routes.js";
import { createGeminiStartupSmokeTest } from "./gemini-smoke.js";
import { createBufferIntegration } from "./buffer.js";
import { registerBufferRoutes, requireBufferWriteProtection } from "./buffer-routes.js";
import { registerMetricoolBufferTransferRoute } from "./metricool-buffer-transfer.js";
import { createMetricoolMediaResolver } from "./metricool-media-resolver.js";
import { createBufferAnalytics } from "./buffer-analytics.js";
import { buildOperationalContext } from "./gemini-context.js";
import { MemoryStore } from "./memory-store.js";
import { registerMemoryRoutes } from "./memory-routes.js";

const app = express();
const port = Number(process.env.PORT || 8787);
const metricoolUrl = process.env.METRICOOL_MCP_URL || "https://ai.metricool.com/mcp";
const adminToken = process.env.WARKA_ADMIN_TOKEN || "";
const gemini = createGeminiService({
  apiKey: process.env.GEMINI_API_KEY || "",
  model: process.env.GEMINI_MODEL || "gemini-3.8-flash"
});

app.disable("x-powered-by");
// Render terminates TLS at its proxy and forwards the original client address.
app.set("trust proxy", 1);
app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: "1mb" }));
app.use(cors({
  origin: process.env.WARKA_ALLOWED_ORIGIN || false,
  methods: ["GET", "POST", "OPTIONS"],
  allowedHeaders: ["Authorization", "Content-Type", "Idempotency-Key", "X-Buffer-Organization-Id", "X-Buffer-Media-Kind", "X-Buffer-Filename"]
}));
app.use("/api/", rateLimit({ windowMs: 60_000, limit: 90 }));

function describeSafeError(error) {
  const message = typeof error?.message === "string" && error.message.trim()
    ? error.message.trim()
    : (typeof error === "string" ? error : "Erro sem mensagem; consulte os campos de diagnóstico.");
  return {
    name: typeof error?.name === "string" ? error.name : typeof error,
    message,
    code: error?.code ?? error?.cause?.code ?? null,
    status: error?.status ?? error?.statusCode ?? error?.cause?.status ?? null,
    cause: typeof error?.cause?.message === "string" ? error.cause.message : null
  };
}

function requireAdmin(req, res, next) {
  const supplied = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  if (!adminToken) return res.status(503).json({ error: "WARKA_ADMIN_TOKEN não configurado no servidor." });
  const a = Buffer.from(supplied);
  const b = Buffer.from(adminToken);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return res.status(401).json({ error: "Não autorizado." });
  }
  next();
}

function createClient(provider) {
  const client = new Client({ name: "warka-operations", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(metricoolUrl), {
    authProvider: provider
  });
  return { client, transport };
}

async function connectMetricool(provider) {
  const pair = createClient(provider);
  await pair.client.connect(pair.transport);
  return pair;
}

const metricoolSession = createMetricoolSessionManager({
  connect: async () => {
    const provider = await createMetricoolOAuthProvider();
    const savedTokens = await provider.tokens();
    if (!hasOAuthCredentials(savedTokens)) {
      const error = new Error("Metricool ainda não autorizado. Use Conectar Metricool.");
      error.name = "MetricoolAuthorizationRequiredError";
      throw error;
    }
    return connectMetricool(provider);
  }
});

function frontendRedirect(status) {
  const base = process.env.WARKA_FRONTEND_URL;
  if (!base) throw new Error("WARKA_FRONTEND_URL não configurado.");
  const target = new URL(base);
  if (target.protocol !== "https:") throw new Error("WARKA_FRONTEND_URL precisa usar HTTPS.");
  target.searchParams.set("metricool", status);
  return target.toString();
}

app.get("/api/health", (_, res) => res.json({ ok: true, service: "warka-backend" }));

// Confirms backend reachability and the admin token without requiring Metricool OAuth.
app.get("/api/admin/status", requireAdmin, (_, res) =>
  res.json({ ok: true, service: "warka-backend", authenticated: true })
);

registerOAuthRoutes({ app, requireAdmin, createMetricoolOAuthProvider, createClient, connectMetricool, frontendRedirect, metricoolUrl, metricoolSession, describeOAuthErrorSafe });

async function withMetricool(req, res, operation) {
  let mcpConnected = false;
  try {
    const pair = await metricoolSession.get();
    mcpConnected = true;
    const result = await operation(pair.client);
    return res.json(result);
  } catch (error) {
    console.error("Metricool MCP request failed:", JSON.stringify(describeSafeError(error)));
    if (error?.name === "MetricoolAuthorizationRequiredError") {
      return res.status(409).json({ connected: false, error: error.message });
    }
    if (error?.name === "MetricoolToolExecutionError") {
      return res.status(422).json({
        connected: true,
        operationFailed: true,
        tool: error.toolName,
        error: error.message,
        details: error.toolArguments || null
      });
    }
    return res.status(502).json({
      connected: mcpConnected,
      operationFailed: mcpConnected,
      error: mcpConnected
        ? "A conexão MCP foi estabelecida, mas a operação solicitada falhou."
        : "Falha ao estabelecer ou recuperar a sessão Metricool MCP.",
      diagnostic: {
        ...describeSafeError(error),
        session: metricoolSession.status()
      }
    });
  }
}

app.get("/api/metricool/oauth/fitness", requireAdmin, async (req, res) => {
  try {
    const provider = await createMetricoolOAuthProvider();
    return res.json(evaluateOAuthFitness({ env: process.env, store: provider.store }));
  } catch (error) {
    console.error("OAuth fitness check failed:", JSON.stringify(describeOAuthErrorSafe(error)));
    return res.status(500).json({ ok: false, error: "Não foi possível executar o diagnóstico OAuth." });
  }
});

app.get("/api/metricool/status", requireAdmin, (req, res) =>
  withMetricool(req, res, async client => {
    const { tools = [] } = await client.listTools();
    return { connected: true, toolCount: tools.length, tools: tools.map(tool => ({
      name: tool.name,
      description: tool.description || "",
      inputSchema: tool.inputSchema || { type: "object", properties: {} }
    })) };
  })
);

app.get("/api/metricool/brands", requireAdmin, (req, res) =>
  withMetricool(req, res, async client => {
    const { tools = [] } = await client.listTools();
    const brandsTool = findBrandsTool(tools);
    if (!brandsTool) {
      const error = new Error("O Metricool MCP não anunciou nenhuma ferramenta relacionada a marcas.");
      error.name = "MetricoolToolExecutionError";
      error.toolName = "brands";
      throw error;
    }
    const schema = brandsTool.inputSchema || { type: "object", properties: {} };
    const required = requiredToolArguments(brandsTool);
    if (required.length) {
      const error = new Error("A ferramenta de marcas exige argumentos. Selecione-a na lista de ferramentas e preencha os campos obrigatórios.");
      error.name = "MetricoolToolExecutionError";
      error.toolName = brandsTool.name;
      error.toolArguments = { required, inputSchema: schema };
      throw error;
    }
    return { ok: true, tool: brandsTool.name, result: await callMetricoolTool(client, brandsTool, {}) };
  })
);

registerScheduledPostsRoute({
  app,
  requireAdmin,
  withMetricool,
  callTool: callMetricoolTool
});

registerMetricoolCallRoute({ app, requireAdmin, withMetricool, callTool: callMetricoolTool });

const bufferIntegration = createBufferIntegration();
// Etapa 3: memória operacional. Sem DATABASE_URL, rotas respondem 503 e o
// restante do backend segue igual; falha de log nunca vira falha da operação.
let memoryStore = null;
if (process.env.DATABASE_URL) {
  MemoryStore.create({ connectionString: process.env.DATABASE_URL })
    .then(store => { memoryStore = store; })
    .catch(error => console.error("MemoryStore indisponível:", error.message));
}
const memoryLog = event => { if (memoryStore) memoryStore.logEvent(event).catch(e => console.error("memory log:", e.message)); };
const memoryStoreProxy = new Proxy({}, { get: (_, prop) => (...args) => {
  if (!memoryStore) { const e = new Error("Memória operacional indisponível (DATABASE_URL)."); e.status = 503; throw e; }
  return memoryStore[prop](...args);
} });
registerMemoryRoutes({ app, requireAdmin, requireWriteProtection: requireBufferWriteProtection, store: memoryStoreProxy });

registerGeminiRoutes({
  app,
  requireAdmin,
  gemini,
  memoryLog,
  contextProvider: () => buildOperationalContext({ buffer: bufferIntegration })
});
registerBufferRoutes({
  app,
  requireAdmin,
  buffer: bufferIntegration,
  memoryLog,
  analytics: createBufferAnalytics()
});

// Metricool -> Buffer fallback transfer. Dry-run by default and never
// downloads media; execute needs explicit human confirmation in the request
// body. The media resolver only downloads from the static.metricool.com
// allowlist (see server/metricool-media-resolver.js); a resolver failure
// reports the item as pending_manual with the resolver's fixed code instead
// of publishing without its media (see server/TRANSFER.md).
registerMetricoolBufferTransferRoute({
  app,
  requireAdmin,
  requireWriteProtection: requireBufferWriteProtection,
  withMetricool,
  callTool: callMetricoolTool,
  buffer: bufferIntegration,
  mediaResolver: createMetricoolMediaResolver(),
  memoryLog
});

const runGeminiStartupSmokeTest = createGeminiStartupSmokeTest({
  // Temporary, non-secret, time-limited flag; unset it after the smoke test.
  expiresAt: process.env.WARKA_GEMINI_SMOKE_TEST_EXPIRES_AT,
  generate: prompt => gemini.generate(prompt)
});

app.listen(port, "0.0.0.0", () => {
  console.log("Warka backend listening on port " + port);
  void runGeminiStartupSmokeTest();
});
