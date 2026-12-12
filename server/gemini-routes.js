import { GeminiServiceError } from "./gemini.js";

export function registerGeminiRoutes({ app, requireAdmin, gemini }) {
  app.get("/api/gemini/status", requireAdmin, async (_, res) => {
    // Status verificado de verdade: chave presente não basta para dizer
    // "conectado". verify() consulta o modelo na API (com cache curto).
    const status = typeof gemini.verify === "function"
      ? await gemini.verify()
      : { ...gemini.status(), verified: false };
    return res.json({
      ok: status.verified === true,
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
      const result = await gemini.generate(prompt.trim());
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
      return res.status(status).json({
        ok: false,
        error: error instanceof GeminiServiceError
          ? error.message
          : "Não foi possível concluir a solicitação ao Gemini."
      });
    }
  });
}
