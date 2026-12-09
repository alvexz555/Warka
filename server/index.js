import "dotenv/config";
import express from "express";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const app = express();
const PORT = Number(process.env.PORT || 8787);
const MCP_URL = process.env.METRICOOL_MCP_URL || "https://ai.metricool.com/mcp";
const API_KEY = process.env.METRICOOL_API_KEY || "";
const ADMIN_TOKEN = process.env.WARKA_ADMIN_TOKEN || "";

app.disable("x-powered-by");
app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: "1mb" }));
app.use("/api/", rateLimit({ windowMs: 60_000, limit: 90, standardHeaders: true, legacyHeaders: false }));

function authorize(req, res, next) {
  if (!ADMIN_TOKEN) return res.status(503).json({ error: "WARKA_ADMIN_TOKEN não foi configurado no servidor." });
  const supplied = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  if (!supplied || supplied !== ADMIN_TOKEN) return res.status(401).json({ error: "Não autorizado." });
  next();
}

async function withMetricool(fn) {
  if (!API_KEY) throw Object.assign(new Error("Configure METRICOOL_API_KEY no ambiente do servidor."), { status: 503 });
  const client = new Client({ name: "warka-operations", version: "0.2.0" });
  const transport = new StreamableHTTPClientTransport(new URL(MCP_URL), {
    requestInit: { headers: { "X-Mc-Auth": API_KEY } }
  });
  try {
    await client.connect(transport);
    return await fn(client);
  } finally {
    try { await client.close(); } catch {}
    try { await transport.close(); } catch {}
  }
}

app.get("/api/health", (_req, res) => res.json({ ok: true, service: "warka-backend" }));

app.get("/api/metricool/status", authorize, async (_req, res) => {
  try {
    const result = await withMetricool(async client => {
      const { tools = [] } = await client.listTools();
      return { connected: true, toolCount: tools.length, tools: tools.map(t => ({ name: t.name, description: t.description || "" })) };
    });
    res.json({ configured: true, ...result });
  } catch (error) {
    res.status(error.status || 502).json({ configured: Boolean(API_KEY), connected: false, error: error.message || "Falha ao consultar Metricool MCP." });
  }
});

app.get("/api/metricool/brands", authorize, async (_req, res) => {
  try {
    const result = await withMetricool(async client => {
      const { tools = [] } = await client.listTools();
      const tool = tools.find(t => /get[_-]?brands|brands/i.test(t.name));
      if (!tool) throw new Error("O servidor MCP conectou, mas não anunciou uma ferramenta de listagem de marcas.");
      return await client.callTool({ name: tool.name, arguments: {} });
    });
    res.json({ ok: true, result });
  } catch (error) {
    res.status(error.status || 502).json({ ok: false, error: error.message || "Não foi possível carregar as marcas." });
  }
});

app.post("/api/metricool/call", authorize, async (req, res) => {
  const { name, arguments: args = {} } = req.body || {};
  if (typeof name !== "string" || !name.trim() || !args || typeof args !== "object" || Array.isArray(args)) {
    return res.status(400).json({ error: "Informe o nome da ferramenta e um objeto arguments." });
  }
  try {
    const result = await withMetricool(async client => {
      const { tools = [] } = await client.listTools();
      if (!tools.some(tool => tool.name === name)) throw new Error("Ferramenta não disponível no servidor Metricool conectado.");
      return await client.callTool({ name, arguments: args });
    });
    res.json({ ok: true, result });
  } catch (error) {
    res.status(error.status || 502).json({ ok: false, error: error.message || "Falha ao executar ferramenta Metricool." });
  }
});

app.listen(PORT, () => console.log(`Warka backend listening on :${PORT}`));
