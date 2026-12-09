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
import { extractMcpError, findBrandsTool, requiredToolArguments, hasOAuthCredentials } from "./metricool-tools.js";

const app = express();
const port = Number(process.env.PORT || 8787);
const metricoolUrl = process.env.METRICOOL_MCP_URL || "https://ai.metricool.com/mcp";
const adminToken = process.env.WARKA_ADMIN_TOKEN || "";

app.disable("x-powered-by");
// Render terminates TLS at its proxy and forwards the original client address.
app.set("trust proxy", 1);
app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: "1mb" }));
app.use(cors({
  origin: process.env.WARKA_ALLOWED_ORIGIN || false,
  methods: ["GET", "POST", "OPTIONS"],
  allowedHeaders: ["Authorization", "Content-Type"]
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

async function callMetricoolTool(client, tool, args = {}) {
  const result = await client.callTool({ name: tool.name, arguments: args });
  const detail = extractMcpError(result);
  if (detail) {
    const error = new Error(detail);
    error.name = "MetricoolToolExecutionError";
    error.toolName = tool.name;
    error.toolArguments = args;
    throw error;
  }
  return result;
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

// Starts the official Metricool MCP OAuth authorization-code + PKCE flow.
app.post("/api/metricool/oauth/start", requireAdmin, async (_, res) => {
  let provider;
  let pair;
  try {
    provider = await createMetricoolOAuthProvider();
    provider.authorizationUrl = null;
    pair = createClient(provider);
    try {
      await pair.client.connect(pair.transport);
      const { tools = [] } = await pair.client.listTools();
      return res.json({ connected: true, toolCount: tools.length });
    } catch (error) {
      if (provider.authorizationUrl) {
        return res.json({ connected: false, authorizationUrl: provider.authorizationUrl });
      }
      throw error;
    }
  } catch (error) {
    return res.status(502).json({ error: error.message || "Não foi possível iniciar o OAuth do Metricool." });
  } finally {
    if (pair) {
      try { await pair.client.close(); } catch {}
      try { await pair.transport.close(); } catch {}
    }
  }
});

// OAuth callback is protected by the one-time random state generated before redirect.
app.get("/api/metricool/oauth/callback", async (req, res) => {
  let provider;
  let authTransport;
  let pair;
  let stage = "provider_initialization";
  try {
    provider = await createMetricoolOAuthProvider();
    stage = "state_validation";
    const expected = provider.store.data.state || "";
    const received = String(req.query.state || "");
    const a = Buffer.from(expected);
    const b = Buffer.from(received);
    if (!expected || a.length !== b.length || !timingSafeEqual(a, b)) {
      return res.status(400).send("Sessão OAuth inválida ou expirada. Volte à Warka e tente conectar novamente.");
    }
    if (req.query.error || !req.query.code) {
      stage = "authorization_response";
      await provider.clearAuthorizationState();
      return res.redirect(frontendRedirect("error"));
    }

    stage = "token_exchange";
    // Record only non-secret transaction facts before exchanging the one-time code.
    const oauthTransaction = {
      codePresent: typeof req.query.code === "string" && req.query.code.length > 0,
      stateMatched: true,
      verifierPresent: typeof provider.store.data.verifier === "string" && provider.store.data.verifier.length > 0,
      clientRegistered: Object.keys(provider.store.data.clients || {}).length > 0,
      callbackParameterNames: Object.keys(req.query).filter(key => !/code|token|secret/i.test(key)).slice(0, 12)
    };
    await provider.store.update(data => {
      data.lastDiagnostic = {
        at: new Date().toISOString(),
        stage: "token_exchange_started",
        success: false,
        transaction: oauthTransaction,
        error: null
      };
    });
    authTransport = new StreamableHTTPClientTransport(new URL(metricoolUrl), {
      authProvider: provider
    });
    await authTransport.finishAuth(new URLSearchParams(
      Object.entries(req.query).map(([key, value]) => [key, String(value)])
    ));
    await provider.clearAuthorizationState();
    await metricoolSession.reset();

    stage = "mcp_reconnect";
    pair = await connectMetricool(provider);
    stage = "mcp_list_tools";
    const { tools = [] } = await pair.client.listTools();
    if (!tools.length) throw new Error("OAuth concluído, mas o servidor não anunciou ferramentas MCP.");
    await provider.store.update(data => {
      data.lastDiagnostic = { at: new Date().toISOString(), stage: "complete", success: true, toolCount: tools.length, error: null };
    });
    return res.redirect(frontendRedirect("connected"));
  } catch (error) {
    const safeError = describeOAuthErrorSafe(error);
    console.error("Metricool OAuth callback failed:", JSON.stringify({ stage, ...safeError }));
    if (provider) {
      try {
        await provider.store.update(data => {
          const previous = data.lastDiagnostic?.transaction || null;
          data.lastDiagnostic = {
            at: new Date().toISOString(),
            stage,
            success: false,
            transaction: previous,
            error: safeError
          };
        });
      } catch (diagnosticError) {
        console.error("Could not persist OAuth diagnostic:", JSON.stringify(describeOAuthErrorSafe(diagnosticError)));
      }
    }
    try {
      if (provider) await provider.clearAuthorizationState();
      return res.redirect(frontendRedirect("error"));
    } catch {
      return res.status(502).send("Não foi possível concluir a conexão Metricool. Verifique a configuração do backend.");
    }
  } finally {
    if (pair) {
      try { await pair.client.close(); } catch {}
      try { await pair.transport.close(); } catch {}
    }
    if (authTransport) {
      try { await authTransport.close(); } catch {}
    }
  }
});

app.post("/api/metricool/oauth/disconnect", requireAdmin, async (req, res) => {
  try {
    await (await createMetricoolOAuthProvider()).disconnect();
    await metricoolSession.reset();
    res.json({ ok: true, connected: false, message: "Credenciais locais removidas. Se necessário, revogue também o acesso na sua conta Metricool." });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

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

app.post("/api/metricool/call", requireAdmin, (req, res) => {
  const { name, arguments: args = {} } = req.body || {};
  if (typeof name !== "string" || !args || typeof args !== "object" || Array.isArray(args)) {
    return res.status(400).json({ error: "Nome e argumentos inválidos." });
  }
  return withMetricool(req, res, async client => {
    const { tools = [] } = await client.listTools();
    const tool = tools.find(item => item.name === name);
    if (!tool) throw new Error("Ferramenta não disponível neste servidor MCP. Atualize a lista de ferramentas e tente novamente.");
    return { ok: true, tool: name, result: await callMetricoolTool(client, tool, args) };
  });
});

app.listen(port, "0.0.0.0", () => console.log("Warka backend listening on port " + port));
