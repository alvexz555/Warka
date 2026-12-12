import { createBufferOperations } from "./buffer-operations.js";
import { uploadBufferMedia } from "./buffer-media.js";
import { createHash, randomBytes } from "node:crypto";
import { createBufferStore } from "./buffer-store.js";
import { runIdempotentBufferWrite } from "./buffer-idempotency.js";
import { AUTHORIZATION_ENDPOINT, TOKEN_ENDPOINT, GRAPHQL_ENDPOINT, REQUEST_TIMEOUT_MS, ACCESS_TOKEN_SKEW_MS, PAGE_SIZE, MAX_PAGES, MAX_POSTS, REQUIRED_SCOPES, ORGANIZATIONS_QUERY, CHANNELS_QUERY, SCHEDULED_POSTS_QUERY, CREATE_POST_MUTATION, configuredValues, oauthError, safeEqual, validateTokenPayload, parseJsonResponse } from "./buffer-internals.js";
export function createBufferIntegration({
  env = process.env,
  fetchImpl = globalThis.fetch,
  clock = () => Date.now(),
  storeFactory = createBufferStore,
  sleepImpl = ms => new Promise(resolve => setTimeout(resolve, ms))
} = {}) {
  let storePromise = null;
  let refreshInFlight = null;
  function getStore() {
    if (!storePromise) {
      const pending = Promise.resolve().then(() => storeFactory({ env }));
      storePromise = pending;
      pending.catch(() => {
        if (storePromise === pending) storePromise = null;
      });
    }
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
    const accessTokenUsable = Boolean(tokens?.access_token && Number.isFinite(tokens?.expires_at) &&
      tokens.expires_at > clock() + ACCESS_TOKEN_SKEW_MS);
    const reauthorizationRequired = Boolean(state.refresh_pending && !accessTokenUsable);
    const connected = Boolean(tokens?.access_token && tokens?.refresh_token) && !reauthorizationRequired;
    return {
      connected,
      configured: true,
      expiresAt: Number.isFinite(tokens?.expires_at) ? new Date(tokens.expires_at).toISOString() : null,
      scopes: typeof tokens?.scope === "string" ? tokens.scope.split(/\s+/).filter(Boolean) : [],
      ...(state.refresh_pending ? { reauthorizationRequired } : {})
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
    authorization.searchParams.set("scope", [...REQUIRED_SCOPES, 'assets:write'].join(" "));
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
      if (stored && safeEqual(stored.state, state)) {
        data.pending = null;
        const now = clock();
        if (Number.isFinite(stored.issued_at) && now - stored.issued_at <= 10 * 60_000 && now >= stored.issued_at) {
          pending = stored;
        }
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
    await (await getStore()).update(data => {
      data.tokens = tokens;
      data.refresh_pending = null;
    });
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
    let claim = null;
    await store.update(data => {
      const tokens = data.tokens;
      if (!tokens?.refresh_token) {
        throw oauthError("BufferReauthorizationRequiredError", "Buffer precisa ser conectado novamente.");
      }
      if (Number.isFinite(tokens.expires_at) && tokens.expires_at > clock() + ACCESS_TOKEN_SKEW_MS) {
        result = tokens;
        return;
      }
      if (data.refresh_pending) {
        throw oauthError("BufferReauthorizationRequiredError", "A renovação Buffer ficou incerta; reconecte a integração para continuar.");
      }
      claim = {
        id: randomBytes(16).toString("hex"),
        tokens: { ...tokens }
      };
      data.refresh_pending = { id: claim.id, started_at: clock() };
    });
    if (result) return result;
    const body = new URLSearchParams({
      client_id: env.BUFFER_CLIENT_ID.trim(),
      client_secret: env.BUFFER_CLIENT_SECRET,
      grant_type: "refresh_token",
      refresh_token: claim.tokens.refresh_token
    });
    let rotated;
    try {
      const response = await fetchImpl(TOKEN_ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
        body,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      });
      const payload = await parseJsonResponse(response, "Buffer token endpoint");
      rotated = validateTokenPayload(payload, clock(), { previousScope: claim.tokens.scope });
      if (rotated.refresh_token === claim.tokens.refresh_token) {
        throw oauthError("BufferTokenResponseError", "Buffer não rotacionou o token de renovação; reconecte a integração.");
      }
    } catch {
      throw oauthError("BufferReauthorizationRequiredError", "Não foi possível confirmar a renovação Buffer; reconecte a integração antes de tentar novamente.");
    }
    try {
      await store.update(data => {
        if (data.refresh_pending?.id !== claim.id) {
          throw oauthError("BufferReauthorizationRequiredError", "A renovação Buffer foi substituída; reconecte a integração se necessário.");
        }
        data.tokens = rotated;
        data.refresh_pending = null;
      });
    } catch {
      throw oauthError("BufferReauthorizationRequiredError", "Não foi possível salvar a renovação Buffer; reconecte a integração para continuar.");
    }
    return rotated;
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
  async function graphQLOnce(query, variables = {}, { write = false } = {}) {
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
      throw oauthError(write ? "BufferWriteIndeterminateError" : "BufferUpstreamError", write
        ? "O resultado da operação Buffer é indeterminado; verifique os posts antes de tentar novamente."
        : "Não foi possível consultar a API Buffer.");
    }
    if (write && response.status >= 500) {
      throw oauthError("BufferWriteIndeterminateError", "O resultado da operação Buffer é indeterminado; verifique os posts antes de tentar novamente.");
    }
    let payload;
    try {
      payload = await parseJsonResponse(response, "Buffer GraphQL API");
    } catch (error) {
      if (write) throw oauthError("BufferWriteIndeterminateError", "Resultado indeterminado; verifique os posts antes de tentar novamente.");
      throw error;
    }
    if (Array.isArray(payload?.errors) && payload.errors.length) {
      const code = payload.errors.find(item => typeof item?.extensions?.code === "string")?.extensions?.code;
      if (code === "UNAUTHENTICATED" || code === "UNAUTHORIZED") {
        throw oauthError("BufferReauthorizationRequiredError", "Buffer não autorizou a leitura; reconecte a integração.");
      }
      if (!write && (code === "RATE_LIMITED" || code === "TOO_MANY_REQUESTS")) {
        throw oauthError("BufferRateLimitError", "O Buffer limitou temporariamente as consultas; aguarde alguns instantes e tente novamente.");
      }
      throw oauthError(write ? "BufferWriteIndeterminateError" : "BufferGraphQLError", write
        ? "Buffer não confirmou a criação do post."
        : "Buffer retornou um erro GraphQL ao consultar posts.");
    }
    return payload?.data;
  }
  async function graphQL(query, variables = {}, { write = false } = {}) {
    // Reads are idempotent: a burst of writes (e.g. a Metricool -> Buffer
    // transfer) can leave the Buffer API rate-limiting or briefly
    // unavailable, so retry transient read failures with short backoff.
    // Writes are never retried automatically.
    const delays = [600, 1_500];
    for (let attempt = 0; ; attempt++) {
      try {
        return await graphQLOnce(query, variables, { write });
      } catch (error) {
        const transient = error?.name === "BufferRateLimitError" || error?.name === "BufferUpstreamError";
        if (write || !transient || attempt >= delays.length) throw error;
        const retryAfterMs = Number(error.retryAfterMs);
        await sleepImpl(Number.isFinite(retryAfterMs) && retryAfterMs > 0 ? retryAfterMs : delays[attempt]);
      }
    }
  }
  const { channels, createPost: executeCreatePost, scheduledPosts } = createBufferOperations({ graphQL, requireConfigured, clock });
  async function createPost(input, intentId) {
    const store = await getStore();
    const effectiveIntentId = typeof intentId === "string" && intentId ? intentId : randomBytes(24).toString("hex");
    return runIdempotentBufferWrite({
      store,
      intentId: effectiveIntentId,
      payload: input,
      execute: () => executeCreatePost(input),
      // Re-running a completed intent recreates the post only when it is
      // provably gone from the scheduled queue. A post whose due time has
      // passed may already have been published, so absence then proves
      // nothing and counts as existing. A truncated queue read also fails
      // closed via the verification error path.
      verifyCompleted: async result => {
        const priorPost = result?.post;
        if (!priorPost?.id) return true;
        const dueAtMs = typeof priorPost.dueAt === "string" ? Date.parse(priorPost.dueAt) : NaN;
        if (Number.isFinite(dueAtMs) && dueAtMs <= clock()) return true;
        const { posts, truncated } = await scheduledPosts();
        if (truncated) throw new Error("queue read truncated");
        return posts.some(post => post.id === priorPost.id);
      },
      clock
    });
  }
  return {
    status,
    startAuthorization,
    finishAuthorization,
    scheduledPosts,
    channels,
    createPost,
    uploadMedia: input => uploadBufferMedia(input, { graphQL, accessToken, fetchImpl }),
    _constants: { AUTHORIZATION_ENDPOINT, TOKEN_ENDPOINT, GRAPHQL_ENDPOINT, PAGE_SIZE, MAX_PAGES, MAX_POSTS }
  };
}
