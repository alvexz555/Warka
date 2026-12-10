import { createHash, randomBytes } from "node:crypto";
import { createBufferStore } from "./buffer-store.js";
import { AUTHORIZATION_ENDPOINT, TOKEN_ENDPOINT, GRAPHQL_ENDPOINT, REQUEST_TIMEOUT_MS, ACCESS_TOKEN_SKEW_MS, PAGE_SIZE, MAX_PAGES, MAX_POSTS, ORGANIZATIONS_QUERY, SCHEDULED_POSTS_QUERY, configuredValues, oauthError, safeEqual, validateTokenPayload, parseJsonResponse } from "./buffer-internals.js";

export function createBufferIntegration({
  env = process.env,
  fetchImpl = globalThis.fetch,
  clock = () => Date.now(),
  storeFactory = createBufferStore
} = {}) {
  let storePromise = null;
  let refreshInFlight = null;

  function getStore() {
    if (!storePromise) storePromise = Promise.resolve(storeFactory({ env }));
    return storePromise;
  }

  function requireConfigured() {
    const config = configuredValues(env);
    if (!config.configured) {
      throw oauthError("BufferNotConfiguredError", `Integração Buffer incompleta: ${config.missing.join(", ")}.`);
    }
    return config;
  }

  async function status() {
    const config = configuredValues(env);
    if (!config.configured) return { connected: false, configured: false, missing: config.missing };
    const store = await getStore();
    const state = await store.read();
    const tokens = state.tokens;
    // Presence of stored credentials is not a live authentication test.
    const connected = Boolean(tokens?.access_token && tokens?.refresh_token);
    return {
      connected,
      configured: true,
      expiresAt: Number.isFinite(tokens?.expires_at) ? new Date(tokens.expires_at).toISOString() : null,
      scopes: typeof tokens?.scope === "string" ? tokens.scope.split(/\s+/).filter(Boolean) : []
    };
  }

  async function startAuthorization() {
    const config = requireConfigured();
    const state = randomBytes(32).toString("base64url");
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier, "ascii").digest("base64url");
    const issuedAt = clock();
    const store = await getStore();
    await store.update(data => {
      data.pending = { state, verifier, issued_at: issuedAt };
    });

    const authorization = new URL(AUTHORIZATION_ENDPOINT);
    authorization.searchParams.set("client_id", env.BUFFER_CLIENT_ID.trim());
    authorization.searchParams.set("redirect_uri", config.redirectUri);
    authorization.searchParams.set("response_type", "code");
    authorization.searchParams.set("scope", "account:read posts:read offline_access");
    authorization.searchParams.set("state", state);
    authorization.searchParams.set("code_challenge", challenge);
    authorization.searchParams.set("code_challenge_method", "S256");
    authorization.searchParams.set("prompt", "consent");
    return { url: authorization.toString() };
  }

  async function takePending(state) {
    if (typeof state !== "string" || state.length < 32 || state.length > 256) {
      throw oauthError("BufferInvalidStateError", "Não foi possível validar esta tentativa de conexão Buffer.");
    }
    const store = await getStore();
    let pending = null;
    await store.update(data => {
      const stored = data.pending;
      // Consume once, even on an expired/mismatched callback. Never retain a verifier on failure.
      data.pending = null;
      if (stored && safeEqual(stored.state, state) && clock() - stored.issued_at <= 10 * 60_000 && clock() >= stored.issued_at) {
        pending = stored;
      }
    });
    if (!pending) throw oauthError("BufferInvalidStateError", "Não foi possível validar esta tentativa de conexão Buffer; inicie a conexão novamente.");
    return pending;
  }

  async function exchangeCode(code, verifier) {
    const { redirectUri } = requireConfigured();
    const body = new URLSearchParams({
      client_id: env.BUFFER_CLIENT_ID.trim(),
      client_secret: env.BUFFER_CLIENT_SECRET,
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
      code_verifier: verifier
    });
    let response;
    try {
      response = await fetchImpl(TOKEN_ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
        body,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      });
    } catch {
      throw oauthError("BufferUpstreamError", "Não foi possível completar a autorização com o Buffer.");
    }
    const payload = await parseJsonResponse(response, "Buffer token endpoint");
    const tokens = validateTokenPayload(payload, clock());
    await (await getStore()).update(data => { data.tokens = tokens; });
    return { connected: true };
  }

  async function finishAuthorization({ code, state, error: providerError }) {
    requireConfigured();
    const pending = await takePending(state);
    if (typeof providerError === "string" && providerError) {
      throw oauthError("BufferConsentDeniedError", "A autorização Buffer não foi concedida.");
    }
    if (typeof code !== "string" || !code || code.length > 4096) {
      throw oauthError("BufferCallbackError", "Buffer não retornou um código de autorização válido.");
    }
    return exchangeCode(code, pending.verifier);
  }

  async function refreshTokens() {
    const store = await getStore();
    let result = null;
    // The update is serialized locally and holds a PostgreSQL row lock in production,
    // so separate workers cannot reuse a single-use refresh token concurrently.
    await store.update(async data => {
      const tokens = data.tokens;
      if (!tokens?.refresh_token) throw oauthError("BufferReauthorizationRequiredError", "Buffer precisa ser conectado novamente.");
      if (Number.isFinite(tokens.expires_at) && tokens.expires_at > clock() + ACCESS_TOKEN_SKEW_MS) {
        result = tokens;
        return;
      }
      const body = new URLSearchParams({
        client_id: env.BUFFER_CLIENT_ID.trim(),
        client_secret: env.BUFFER_CLIENT_SECRET,
        grant_type: "refresh_token",
        refresh_token: tokens.refresh_token
      });
      let response;
      try {
        response = await fetchImpl(TOKEN_ENDPOINT, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
          body,
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
        });
      } catch {
        throw oauthError("BufferUpstreamError", "Não foi possível renovar a autorização Buffer.");
      }
      const payload = await parseJsonResponse(response, "Buffer token endpoint");
      // Buffer refresh tokens are single-use. Require the rotated token and persist the full pair before returning.
      const rotated = validateTokenPayload(payload, clock(), { previousScope: tokens.scope });
      data.tokens = rotated;
      result = rotated;
    });
    return result;
  }

  async function accessToken() {
    const store = await getStore();
    const { tokens } = await store.read();
    if (!tokens?.access_token) throw oauthError("BufferAuthorizationRequiredError", "Conecte o Buffer para consultar os agendados.");
    if (Number.isFinite(tokens.expires_at) && tokens.expires_at > clock() + ACCESS_TOKEN_SKEW_MS) return tokens.access_token;
    if (!refreshInFlight) {
      refreshInFlight = refreshTokens().finally(() => { refreshInFlight = null; });
    }
    const refreshed = await refreshInFlight;
    return refreshed.access_token;
  }

  async function graphQL(query, variables = {}) {
    const token = await accessToken();
    let response;
    try {
      response = await fetchImpl(GRAPHQL_ENDPOINT, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ query, variables }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      });
    } catch {
      throw oauthError("BufferUpstreamError", "Não foi possível consultar a API Buffer.");
    }
    const payload = await parseJsonResponse(response, "Buffer GraphQL API");
    if (Array.isArray(payload?.errors) && payload.errors.length) {
      const code = payload.errors.find(item => typeof item?.extensions?.code === "string")?.extensions?.code;
      if (code === "UNAUTHENTICATED" || code === "UNAUTHORIZED") {
        throw oauthError("BufferReauthorizationRequiredError", "Buffer não autorizou a leitura; reconecte a integração.");
      }
      throw oauthError("BufferGraphQLError", "Buffer retornou um erro GraphQL ao consultar posts.");
    }
    return payload?.data;
  }

  async function scheduledPosts() {
    requireConfigured();
    const data = await graphQL(ORGANIZATIONS_QUERY);
    const organizations = data?.account?.organizations;
    if (!Array.isArray(organizations)) throw oauthError("BufferSchemaError", "A resposta Buffer não incluiu as organizações da conta.");

    const posts = [];
    let truncated = false;
    for (const organization of organizations) {
      if (!organization || typeof organization.id !== "string" || !organization.id) {
        throw oauthError("BufferSchemaError", "Buffer retornou uma organização sem identificador.");
      }
      let after = null;
      const cursors = new Set();
      let pageCount = 0;
      while (true) {
        if (posts.length >= MAX_POSTS) { truncated = true; break; }
        if (pageCount >= MAX_PAGES) { truncated = true; break; }
        const pageData = await graphQL(SCHEDULED_POSTS_QUERY, {
          organizationId: organization.id,
          first: PAGE_SIZE,
          after
        });
        const connection = pageData?.posts;
        if (!connection || !Array.isArray(connection.edges) || typeof connection.pageInfo?.hasNextPage !== "boolean") {
          throw oauthError("BufferSchemaError", "Buffer retornou paginação de posts incompleta.");
        }
        pageCount++;
        for (const edge of connection.edges) {
          const post = edge?.node;
          if (!post || typeof post.id !== "string" || typeof post.text !== "string" ||
              typeof post.dueAt !== "string" || !Number.isFinite(Date.parse(post.dueAt)) ||
              typeof post.channel?.name !== "string" || typeof post.channel?.service !== "string") continue;
          posts.push({
            id: post.id,
            text: post.text,
            dueAt: post.dueAt,
            channel: { name: post.channel.name, service: post.channel.service }
          });
          if (posts.length >= MAX_POSTS) { truncated = true; break; }
        }
        if (posts.length >= MAX_POSTS || !connection.pageInfo.hasNextPage) break;
        const next = connection.pageInfo.endCursor;
        if (typeof next !== "string" || !next || cursors.has(next) || next === after) {
          throw oauthError("BufferPaginationError", "Buffer retornou um cursor de paginação inválido.");
        }
        cursors.add(next);
        after = next;
      }
      if (truncated) break;
    }
    posts.sort((a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt) || a.id.localeCompare(b.id));
    return { posts, truncated };
  }

  return {
    status,
    startAuthorization,
    finishAuthorization,
    scheduledPosts,
    // Exported for deterministic unit tests; route handlers never return token data.
    _constants: { AUTHORIZATION_ENDPOINT, TOKEN_ENDPOINT, GRAPHQL_ENDPOINT, PAGE_SIZE, MAX_PAGES, MAX_POSTS }
  };
}
