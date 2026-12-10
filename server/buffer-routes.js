function callbackHtml(success) {
  const result = success
    ? "Buffer conectado com segurança."
    : "A conexão não foi concluída. Volte à Warka e tente novamente.";
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Buffer | Warka</title><style>body{font:16px system-ui,sans-serif;max-width:34rem;margin:12vh auto;padding:0 1.2rem;color:#242424}h1{font-size:1.4rem}</style></head><body><h1>Conexão Buffer</h1><p>${result}</p><p>Você pode fechar esta janela e voltar à Warka.</p></body></html>`;
}

function setNoStore(res) {
  res.set("Cache-Control", "no-store, no-cache, must-revalidate");
  res.set("Pragma", "no-cache");
  res.set("Referrer-Policy", "no-referrer");
}

function publicError(error) {
  const mapping = {
    BufferNotConfiguredError: [503, "not_configured"],
    BufferInvalidStateError: [400, "invalid_oauth_state"],
    BufferConsentDeniedError: [400, "consent_denied"],
    BufferCallbackError: [400, "invalid_callback"],
    BufferOAuthRejectedError: [502, "oauth_rejected"],
    BufferTokenResponseError: [502, "token_response_invalid"],
    BufferAuthorizationRequiredError: [409, "authorization_required"],
    BufferReauthorizationRequiredError: [409, "reauthorization_required"],
    BufferScopeError: [403, "scope_denied"],
    BufferGraphQLError: [502, "buffer_query_failed"],
    BufferSchemaError: [502, "buffer_response_invalid"],
    BufferPaginationError: [502, "buffer_pagination_invalid"],
    BufferUpstreamError: [502, "buffer_unavailable"]
  };
  return mapping[error?.name] || [500, "buffer_internal_error"];
}

export function registerBufferRoutes({ app, requireAdmin, buffer }) {
  app.get("/api/buffer/status", requireAdmin, async (_req, res) => {
    setNoStore(res);
    try {
      return res.json(await buffer.status());
    } catch {
      return res.status(503).json({ connected: false, configured: true, error: "buffer_storage_unavailable" });
    }
  });

  app.post("/api/buffer/connect", requireAdmin, async (_req, res) => {
    setNoStore(res);
    try {
      return res.json(await buffer.startAuthorization());
    } catch (error) {
      const [status, code] = publicError(error);
      return res.status(status).json({ error: code });
    }
  });

  // Public callback; authorization is bound to the one-time state + PKCE verifier stored server-side.
  app.get("/api/buffer/callback", async (req, res) => {
    setNoStore(res);
    res.set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'");
    const params = req.query || {};
    try {
      await buffer.finishAuthorization({
        code: typeof params.code === "string" ? params.code : null,
        state: typeof params.state === "string" ? params.state : null,
        error: typeof params.error === "string" ? params.error : null
      });
      // Drop OAuth query parameters from the address bar and browser history.
      return res.redirect(303, "/api/buffer/callback/result/success");
    } catch {
      // Do not reflect callback parameters, provider errors, tokens, or exception text into HTML/URLs.
      return res.redirect(303, "/api/buffer/callback/result/failed");
    }
  });

  for (const [result, success] of [["success", true], ["failed", false]]) {
    app.get(`/api/buffer/callback/result/${result}`, (_req, res) => {
      setNoStore(res);
      res.set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'");
      return res.status(200).type("html").send(callbackHtml(success));
    });
  }

  app.get("/api/buffer/scheduled", requireAdmin, async (_req, res) => {
    setNoStore(res);
    try {
      return res.json(await buffer.scheduledPosts());
    } catch (error) {
      const [status, code] = publicError(error);
      return res.status(status).json({ error: code });
    }
  });
}
