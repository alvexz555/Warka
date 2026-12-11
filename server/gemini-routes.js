import { GeminiServiceError } from "./gemini.js";

export function registerGeminiRoutes({ app, requireAdmin, gemini, metricoolTools = null }) {
  app.get("/api/gemini/status", requireAdmin, (_, res) => {
    const status = gemini.status();
    return res.json({
      ok: status.configured,
      ...status
    });
  });

  app.post("/api/gemini/generate", requireAdmin, async (req, res) => {
    const prompt = req.body?.prompt;
    if (typeof prompt !== "string" || !prompt.trim()) {
      return res.status(400).json({ error: "prompt é obrigatório e deve ser um texto." });
    }
    if (prompt.length > 12_000) {
      return res.status(413).json({ error: "prompt excede o limite de 12.000 caracteres." });
    }

    try {
      const useMetricool = req.body?.useMetricool === true;
      const result = await gemini.generate(
        prompt.trim(),
        useMetricool && metricoolTools
          ? { metricoolTools: metricoolTools.createRequestTools() }
          : {}
      );
      return res.json({ ok: true, ...result });
    } catch (error) {
      const status = Number.isInteger(error?.status) && error.status >= 400 && error.status <= 599
        ? error.status
        : 502;
      console.error("Gemini request failed:", JSON.stringify({
        name: error?.name === "GeminiServiceError" ? error.name : "Error",
        status,
        providerCode: error instanceof GeminiServiceError ? error.providerCode : null
      }));
      if (error?.name === "GeminiToolExecutionError") {
        return res.status(502).json({
          ok: false,
          toolFailed: true,
          tool: typeof error.toolName === "string" ? error.toolName : null,
          code: typeof error.code === "string" ? error.code : "tool_failed",
          error: error.message
        });
      }
      return res.status(status).json({
        ok: false,
        error: error instanceof GeminiServiceError
          ? error.message
          : "Não foi possível concluir a solicitação ao Gemini."
      });
    }
  });
}
