const isNonEmptyString = value => typeof value === "string" && value.trim().length > 0;

export function evaluateOAuthFitness({ env = process.env, store } = {}) {
  const publicUrl = String(env.WARKA_PUBLIC_URL || "").replace(/\/$/, "");
  let callbackUrl = null;
  let publicUrlValid = false;
  try {
    const parsed = new URL(publicUrl);
    publicUrlValid = parsed.protocol === "https:" && parsed.pathname === "/" &&
      !parsed.search && !parsed.hash;
    if (publicUrlValid) callbackUrl = parsed.origin + "/api/metricool/oauth/callback";
  } catch {}

  const data = store?.data || {};
  const clients = data.clients && typeof data.clients === "object" ? Object.values(data.clients) : [];
  const registeredUris = clients.flatMap(client =>
    Array.isArray(client?.redirect_uris) ? client.redirect_uris.filter(isNonEmptyString) : []
  );
  const redirectMatch = callbackUrl ? registeredUris.includes(callbackUrl) : false;
  const hasClient = clients.length > 0;
  const hasState = isNonEmptyString(data.state);
  const hasVerifier = isNonEmptyString(data.verifier);
  const hasAccessToken = isNonEmptyString(data.tokens?.access_token);
  const hasRefreshToken = isNonEmptyString(data.tokens?.refresh_token);
  const hasTokens = hasAccessToken || hasRefreshToken;
  const hasDiscovery = Boolean(data.discovery && typeof data.discovery === "object");
  const lastDiagnostic = data.lastDiagnostic && typeof data.lastDiagnostic === "object"
    ? data.lastDiagnostic
    : null;

  const checks = [
    { id: "public_url", label: "URL pública HTTPS", status: publicUrlValid ? "pass" : "fail",
      detail: publicUrlValid ? "URL pública válida." : "WARKA_PUBLIC_URL ausente ou inválida." },
    { id: "oauth_client", label: "Cliente OAuth registrado", status: hasClient ? "pass" : "pending",
      detail: hasClient ? "Metadados do cliente encontrados." : "Ainda não há cliente OAuth salvo." },
    { id: "redirect_uri", label: "Redirect URI", status: !hasClient ? "pending" : redirectMatch ? "pass" : "fail",
      detail: !hasClient ? "Aguardando registro do cliente OAuth." : redirectMatch ? "Callback coincide com um redirect URI registrado." : "Callback atual não coincide com os redirect URIs salvos." },
    { id: "pkce_state", label: "Transação OAuth / PKCE", status: hasState && hasVerifier ? "pass" : hasState || hasVerifier ? "fail" : "idle",
      detail: hasState && hasVerifier ? "State e verificador PKCE presentes." : hasState || hasVerifier ? "State ou verificador PKCE ausente." : "Nenhuma autorização está pendente neste momento." },
    { id: "tokens", label: "Credenciais OAuth persistidas", status: hasTokens ? "pass" : "pending",
      detail: hasAccessToken && hasRefreshToken ? "Access token e refresh token encontrados (valores ocultos)." : hasAccessToken ? "Somente access token encontrado (valor oculto)." : hasRefreshToken ? "Somente refresh token encontrado (valor oculto)." : "Nenhum access token ou refresh token persistido." },
    { id: "discovery", label: "Metadados OAuth", status: hasDiscovery ? "pass" : "pending",
      detail: hasDiscovery ? "Metadados de descoberta encontrados." : "Metadados de descoberta ainda não salvos." }
  ];

  const failed = checks.filter(check => check.status === "fail").length;
  const pending = checks.filter(check => check.status === "pending").length;
  const passed = checks.filter(check => check.status === "pass").length;
  return {
    ok: failed === 0,
    summary: { passed, failed, pending, total: checks.length },
    callbackUrl,
    storage: store?.constructor?.name || "unknown",
    credentialState: {
      hasAccessToken,
      hasRefreshToken,
      tokenType: isNonEmptyString(data.tokens?.token_type) ? data.tokens.token_type : null,
      expiresAt: Number.isFinite(data.tokens?.expires_at) ? data.tokens.expires_at : null,
      savedTokenKeys: data.tokens && typeof data.tokens === "object" ? Object.keys(data.tokens).filter(key => !/token|secret|authorization|code/i.test(key)) : []
    },
    checks,
    lastAttempt: lastDiagnostic
  };
}

export function describeOAuthErrorSafe(error) {
  const safeString = value => typeof value === "string" ? value.slice(0, 500) : null;
  const own = error && (typeof error === "object" || typeof error === "function")
    ? Object.getOwnPropertyNames(error)
    : [];
  const read = key => {
    try { return error?.[key]; } catch { return undefined; }
  };
  const cause = read("cause");
  return {
    name: safeString(read("name")) || typeof error,
    message: safeString(read("message")) || "Erro sem mensagem.",
    code: safeString(read("code")),
    status: Number.isFinite(read("status")) ? read("status") : null,
    errorClass: safeString(error?.constructor?.name) || safeString(read("name")) || typeof error,
    sdkErrorCode: safeString(error?.constructor?.errorCode) || safeString(read("code")),
    oauthError: safeString(read("error")) || safeString(error?.constructor?.errorCode),
    oauthDescription: safeString(read("error_description")) || safeString(read("errorDescription")),
    cause: cause ? {
      name: safeString(cause.name),
      message: safeString(cause.message),
      code: safeString(cause.code),
      status: Number.isFinite(cause.status) ? cause.status : null
    } : null,
    availableProperties: own.filter(key =>
      ["name", "message", "code", "status", "statusCode", "error", "error_description", "errorDescription", "cause"].includes(key)
    )
  };
}
