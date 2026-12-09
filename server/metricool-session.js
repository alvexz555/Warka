export function createMetricoolSessionManager({
  connect,
  now = () => Date.now(),
  baseRetryMs = 1_000,
  maxRetryMs = 30_000
}) {
  let session = null;
  let connecting = null;
  let failures = 0;
  let retryAt = 0;
  let lastError = null;
  let lastConnectedAt = null;
  let lastUsedAt = null;

  async function closeSession(current) {
    if (!current) return;
    try { await current.client?.close(); } catch {}
    try { await current.transport?.close(); } catch {}
  }

  async function reset() {
    const current = session;
    session = null;
    retryAt = 0;
    failures = 0;
    lastError = null;
    await closeSession(current);
  }

  async function get() {
    if (session) {
      try {
        // MCP ping verifies the remote session before reusing it.
        await session.client.ping();
        lastUsedAt = new Date(now()).toISOString();
        return session;
      } catch (error) {
        lastError = error?.message || "A sessão MCP deixou de responder.";
        const stale = session;
        session = null;
        await closeSession(stale);
      }
    }

    if (connecting) return connecting;
    if (now() < retryAt) {
      const error = new Error("Reconexão Metricool em espera após falha temporária.");
      error.code = "METRICOOL_RETRY_BACKOFF";
      error.retryAt = new Date(retryAt).toISOString();
      error.cause = lastError ? new Error(lastError) : undefined;
      throw error;
    }

    connecting = (async () => {
      try {
        const next = await connect();
        if (!next?.client || !next?.transport) {
          throw new Error("A conexão Metricool não retornou cliente e transporte MCP.");
        }
        session = next;
        failures = 0;
        retryAt = 0;
        lastError = null;
        lastConnectedAt = new Date(now()).toISOString();
        lastUsedAt = lastConnectedAt;
        return session;
      } catch (error) {
        failures += 1;
        const delay = Math.min(maxRetryMs, baseRetryMs * (2 ** Math.min(failures - 1, 10)));
        retryAt = now() + delay;
        lastError = error?.message || "Falha ao conectar ao Metricool.";
        throw error;
      } finally {
        connecting = null;
      }
    })();

    return connecting;
  }

  function status() {
    return {
      connected: Boolean(session),
      connecting: Boolean(connecting),
      consecutiveFailures: failures,
      retryAt: retryAt ? new Date(retryAt).toISOString() : null,
      lastConnectedAt,
      lastUsedAt,
      lastError
    };
  }

  return { get, reset, status };
}
