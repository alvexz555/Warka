import { timingSafeEqual } from "node:crypto";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { finishMetricoolAuthorization } from "./oauth-callback.js";

export function registerOAuthRoutes({ app, requireAdmin, createMetricoolOAuthProvider, createClient, connectMetricool, frontendRedirect, metricoolUrl, metricoolSession, describeOAuthErrorSafe }) {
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
    if (req.query.error || typeof req.query.code !== "string" || !req.query.code.trim()) {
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
    await finishMetricoolAuthorization(authTransport, req.query.code);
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

}
