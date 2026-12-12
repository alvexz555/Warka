import { timingSafeEqual } from "node:crypto";

const AUTHORIZATION_ENDPOINT = "https://auth.buffer.com/auth";
const TOKEN_ENDPOINT = "https://auth.buffer.com/token";
const GRAPHQL_ENDPOINT = "https://api.buffer.com";
const REQUEST_TIMEOUT_MS = 15_000;
const ACCESS_TOKEN_SKEW_MS = 60_000;
const PAGE_SIZE = 50;
const MAX_PAGES = 20;
const MAX_POSTS = 1_000;
const REQUIRED_SCOPES = Object.freeze(["account:read", "posts:read", "posts:write", "offline_access"]);

const ORGANIZATIONS_QUERY = `query WarkaBufferOrganizations {
  account { organizations { id name } }
}`;

// Documented read query: `scheduled` is the PostStatus for scheduled posts.
const CHANNELS_QUERY = `query WarkaBufferChannels($organizationId: OrganizationId!) {
  channels(input: { organizationId: $organizationId }) {
    id name displayName service type hasActiveMemberDevice
  }
}`;

const CREATE_POST_MUTATION = `mutation WarkaBufferCreatePost($input: CreatePostInput!) {
  createPost(input: $input) {
    ... on PostActionSuccess { post { id text dueAt } }
    ... on MutationError { message }
  }
}`;

const SCHEDULED_POSTS_QUERY = `query WarkaBufferScheduledPosts($organizationId: OrganizationId!, $first: Int!, $after: String) {
  posts(
    input: { organizationId: $organizationId, filter: { status: [scheduled] } }
    first: $first
    after: $after
  ) {
    edges { cursor node { id text dueAt channel { id name service } } }
    pageInfo { hasNextPage endCursor }
  }
}`;

function configuredValues(env) {
  const redirectUri = String(env.BUFFER_REDIRECT_URI || "").trim();
  let validRedirect = false;
  try {
    const parsed = new URL(redirectUri);
    validRedirect = parsed.protocol === "https:" && !parsed.username && !parsed.password && !parsed.search && !parsed.hash;
  } catch {}
  const encryptionKeyValid = typeof env.WARKA_ENCRYPTION_KEY === "string" && Buffer.byteLength(env.WARKA_ENCRYPTION_KEY, "utf8") >= 32;
  const configured = Boolean(
    String(env.BUFFER_CLIENT_ID || "").trim() &&
    String(env.BUFFER_CLIENT_SECRET || "").trim() &&
    validRedirect && encryptionKeyValid && (env.NODE_ENV !== "production" || Boolean(env.DATABASE_URL))
  );
  const missing = [];
  if (!String(env.BUFFER_CLIENT_ID || "").trim()) missing.push("BUFFER_CLIENT_ID");
  if (!String(env.BUFFER_CLIENT_SECRET || "").trim()) missing.push("BUFFER_CLIENT_SECRET");
  if (!validRedirect) missing.push("BUFFER_REDIRECT_URI (HTTPS, exata e registrada no Buffer)");
  if (!encryptionKeyValid) missing.push("WARKA_ENCRYPTION_KEY (mínimo 32 bytes)");
  if (env.NODE_ENV === "production" && !env.DATABASE_URL) missing.push("DATABASE_URL");
  return { configured, missing, redirectUri };
}

function oauthError(name, message) {
  const error = new Error(message);
  error.name = name;
  return error;
}

function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

function validateTokenPayload(payload, now, { requireRefresh = true, previousScope = null } = {}) {
  if (!payload || typeof payload.access_token !== "string" || !payload.access_token ||
      (requireRefresh && (typeof payload.refresh_token !== "string" || !payload.refresh_token))) {
    throw oauthError("BufferTokenResponseError", "Resposta de token Buffer incompleta; reconecte a integração.");
  }
  const scope = typeof payload.scope === "string" ? payload.scope : previousScope;
  const grantedScopes = typeof scope === "string" ? scope.split(/\s+/).filter(Boolean) : [];
  const missingScopes = REQUIRED_SCOPES.filter(required => !grantedScopes.includes(required));
  if (missingScopes.length) {
    throw oauthError("BufferScopeError", "A autorização Buffer não concedeu todos os escopos necessários.");
  }
  const expiresIn = Number(payload.expires_in);
  if (!Number.isFinite(expiresIn) || expiresIn <= 0 || expiresIn > 31_536_000) {
    throw oauthError("BufferTokenResponseError", "Buffer retornou uma validade de token inválida.");
  }
  return {
    access_token: payload.access_token,
    refresh_token: typeof payload.refresh_token === "string" && payload.refresh_token ? payload.refresh_token : null,
    token_type: typeof payload.token_type === "string" ? payload.token_type : "Bearer",
    scope: typeof scope === "string" ? scope : null,
    expires_at: now + expiresIn * 1_000
  };
}

async function parseJsonResponse(response, serviceName) {
  let result;
  try {
    result = await response.json();
  } catch {
    throw oauthError("BufferUpstreamError", `${serviceName} retornou uma resposta inválida.`);
  }
  if (!response.ok) {
    if (serviceName === "Buffer token endpoint") {
      const denied = result?.error === "access_denied" || result?.error === "invalid_grant" || result?.error === "invalid_client";
      throw oauthError(denied ? "BufferOAuthRejectedError" : "BufferUpstreamError", "Buffer recusou a autorização ou renovação do token.");
    }
    if (response.status === 401) throw oauthError("BufferReauthorizationRequiredError", "A autorização Buffer expirou ou foi revogada; reconecte a integração.");
    if (response.status === 403) throw oauthError("BufferScopeError", "O acesso solicitado foi recusado pelo Buffer.");
    if (response.status === 429) {
      const error = oauthError("BufferRateLimitError", "O Buffer limitou temporariamente as consultas; aguarde alguns instantes e tente novamente.");
      const retryAfter = Number(response.headers?.get?.("retry-after"));
      if (Number.isFinite(retryAfter) && retryAfter > 0) error.retryAfterMs = Math.min(retryAfter * 1_000, 5_000);
      throw error;
    }
    throw oauthError("BufferUpstreamError", `A API Buffer respondeu com HTTP ${response.status}.`);
  }
  return result;
}


export { AUTHORIZATION_ENDPOINT, TOKEN_ENDPOINT, GRAPHQL_ENDPOINT, REQUEST_TIMEOUT_MS, ACCESS_TOKEN_SKEW_MS, PAGE_SIZE, MAX_PAGES, MAX_POSTS, REQUIRED_SCOPES, ORGANIZATIONS_QUERY, CHANNELS_QUERY, SCHEDULED_POSTS_QUERY, CREATE_POST_MUTATION, configuredValues, oauthError, safeEqual, validateTokenPayload, parseJsonResponse };
