import express from 'express';

function safeFrontendReturnUrl(frontendUrl, frontendOrigin) {
  if (typeof frontendUrl !== "string" || !frontendUrl.trim()) return null;
  try {
    const configured = new URL(frontendUrl);
    const allowed = new URL(frontendOrigin);
    if (configured.protocol !== "https:" || configured.username || configured.password ||
        configured.search || configured.hash || allowed.protocol !== "https:" ||
        allowed.username || allowed.password || allowed.pathname !== "/" || allowed.search || allowed.hash ||
        configured.origin !== allowed.origin) return null;
    return configured.toString();
  } catch {
    return null;
  }
}

function callbackHtml(success, frontendUrl) {
  const result = success
    ? "Buffer conectado com segurança."
    : "A conexão não foi concluída. Volte à Warka e tente novamente.";
  const returnAction = frontendUrl
    ? `<p><a href="${frontendUrl}">Voltar à interface Warka</a></p>`
    : "<p>O retorno à interface não está configurado. Acesse a Warka pelo endereço habitual.</p>";
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Buffer | Warka</title><style>body{font:16px system-ui,sans-serif;max-width:34rem;margin:12vh auto;padding:0 1.2rem;color:#242424}h1{font-size:1.4rem}</style></head><body><h1>Conexão Buffer</h1><p>${result}</p>${returnAction}</body></html>`;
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
    BufferUpstreamError: [502, "buffer_unavailable"],
    BufferRateLimitError: [429, "buffer_rate_limited"],
    BufferInvalidInputError: [400, "invalid_post_input"],
    BufferChannelNotFoundError: [404, "channel_unavailable"],
    BufferSchedulingUnsupportedError: [422, "scheduling_type_unsupported"],
    BufferWriteFailedError: [502, "post_creation_failed"],
    BufferWriteIndeterminateError: [502, "write_result_indeterminate"],
    BufferIntentConflictError: [409, "idempotency_key_conflict"],
    BufferIntentAlreadyUsedError: [409, "idempotency_key_already_used"],
    BufferAnalyticsNotConfiguredError: [503, "not_configured"],
    BufferAnalyticsInvalidInputError: [400, "invalid_analytics_input"],
    BufferAnalyticsChannelNotFoundError: [404, "channel_unavailable"],
    BufferAnalyticsAccessError: [502, "buffer_access_denied"],
    BufferAnalyticsUpstreamError: [502, "buffer_unavailable"],
    BufferAnalyticsSchemaError: [502, "buffer_response_invalid"]
  };
  return mapping[error?.name] || [500, "buffer_internal_error"];
}

export function requireBufferWriteProtection(req, res, next) {
  // Admin credentials are sent explicitly as Bearer headers, never ambient cookies.
  // Require JSON to force browser cross-origin writes through the configured CORS preflight.
  const contentType = req.headers?.["content-type"] || "";
  const mediaUpload = req.path === '/api/buffer/assets';
  if (!(mediaUpload ? /^application\/octet-stream(?:\s*;|$)/i : /^application\/json(?:\s*;|$)/i).test(contentType)) {
    return res.status(415).json({ error: "json_content_type_required" });
  }
  const origin = req.headers?.origin;
  const fetchSite = req.headers?.["sec-fetch-site"];
  if (!origin && fetchSite !== "same-origin") return res.status(403).json({ error: "csrf_rejected" });
  if (origin) {
    const allowedOrigin = process.env.WARKA_ALLOWED_ORIGIN;
    let normalized = null;
    try { normalized = new URL(allowedOrigin).origin; } catch {}
    if (!normalized || origin !== normalized) return res.status(403).json({ error: "csrf_rejected" });
  }
  return next();
}

export function registerBufferRoutes({ app, requireAdmin, buffer, analytics = null, memoryLog = null, frontendOrigin = process.env.WARKA_ALLOWED_ORIGIN }) {
  const frontendUrl = safeFrontendReturnUrl(process.env.WARKA_FRONTEND_URL || frontendOrigin, frontendOrigin);
  app.get("/api/buffer/status", requireAdmin, async (_req, res) => {
    setNoStore(res);
    try {
      return res.json(await buffer.status());
    } catch {
      return res.status(503).json({ connected: false, configured: true, error: "buffer_storage_unavailable" });
    }
  });

  app.post("/api/buffer/connect", requireAdmin, requireBufferWriteProtection, async (_req, res) => {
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
      return res.status(200).type("html").send(callbackHtml(success, frontendUrl));
    });
  }

  app.get("/api/buffer/channels", requireAdmin, async (_req, res) => {
    setNoStore(res);
    try {
      return res.json(await buffer.channels());
    } catch (error) {
      const [status, code] = publicError(error);
      return res.status(status).json({ error: code });
    }
  });

  app.get("/api/buffer/analytics/status", requireAdmin, async (_req, res) => {
    setNoStore(res);
    if (!analytics || typeof analytics.status !== "function") {
      return res.json({ configured: false, experimental: true });
    }
    return res.json(analytics.status());
  });

  app.get("/api/buffer/analytics", requireAdmin, async (req, res) => {
    setNoStore(res);
    const params = req.query || {};
    const allowed = new Set(["organizationId", "channelId", "startDateTime", "endDateTime"]);
    if (Object.keys(params).some(key => !allowed.has(key)) ||
        Object.values(params).some(value => typeof value !== "string")) {
      return res.status(400).json({ error: "invalid_analytics_input" });
    }
    if (!analytics || typeof analytics.getMetrics !== "function") {
      return res.status(503).json({ error: "not_configured" });
    }
    try {
      return res.json(await analytics.getMetrics(params));
    } catch (error) {
      const [status, code] = publicError(error);
      return res.status(status).json({ error: code });
    }
  });

  app.post('/api/buffer/assets', requireAdmin, requireBufferWriteProtection, express.raw({ type: 'application/octet-stream', limit: '50mb' }), async (req, res) => {
    setNoStore(res);
    try {
      const filename = decodeURIComponent(req.headers['x-buffer-filename'] || '');
      return res.status(201).json(await buffer.uploadMedia({
        organizationId: req.headers['x-buffer-organization-id'], kind: req.headers['x-buffer-media-kind'], filename, bytes: req.body
      }));
    } catch (error) {
      const [status, code] = publicError(error);
      return res.status(status).json({ error: code });
    }
  });

  app.post("/api/buffer/posts", requireAdmin, requireBufferWriteProtection, async (req, res) => {
    setNoStore(res);
    try {
      const body = req.body;
      if (!body || typeof body !== "object" || Array.isArray(body) ||
          !Object.hasOwn(body, "confirmed") || body.confirmed !== true) {
        return res.status(400).json({ error: "confirmation_required" });
      }
      const { confirmed: _confirmed, ...postInput } = body;
      const intentId = req.headers?.["idempotency-key"];
      if (typeof intentId !== "string" || !/^[A-Za-z0-9._:-]{16,128}$/.test(intentId)) {
        return res.status(400).json({ error: "idempotency_key_required" });
      }
      const created = await buffer.createPost(postInput, intentId);
      memoryLog?.({ actor: 'warka', action: 'buffer.post.create', status: 'ok', detail: {} });
      return res.status(201).json(created);
    } catch (error) {
      memoryLog?.({ actor: 'warka', action: 'buffer.post.create', status: 'error', detail: {} });
      const [status, code] = publicError(error);
      return res.status(status).json({ error: code });
    }
  });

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
