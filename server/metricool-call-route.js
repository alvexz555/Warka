import { assertMetricoolReadOnlyToolCall, assertMetricoolToolConfirmation } from "./metricool-tools.js";

export function registerMetricoolCallRoute({ app, requireAdmin, withMetricool, callTool }) {
  app.post("/api/metricool/call", requireAdmin, (req, res) => {
    const { name, arguments: args = {}, confirmed, confirmedToolName } = req.body || {};
    if (typeof name !== "string" || !args || typeof args !== "object" || Array.isArray(args)) {
      return res.status(400).json({ error: "Nome e argumentos inválidos." });
    }
    try {
      assertMetricoolToolConfirmation({ name, confirmed, confirmedToolName });
    } catch (error) {
      return res.status(error.status || 403).json({ error: error.message, code: error.code });
    }
    return withMetricool(req, res, async client => {
      const { tools = [] } = await client.listTools();
      const tool = tools.find(item => item.name === name);
      if (!tool) throw new Error("Ferramenta não disponível neste servidor MCP. Atualize a lista de ferramentas e tente novamente.");
      assertMetricoolReadOnlyToolCall(tool, args);
      return { ok: true, tool: name, result: await callTool(client, tool, args) };
    });
  });
}
