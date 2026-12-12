import { validateBufferMedia } from "./buffer-media.js";

// Secure media resolver for the Metricool -> Buffer transfer.
//
// The media URL comes from Metricool's scheduled-posts payload, i.e. from an
// upstream response, so it is treated as untrusted input (SSRF surface).
// Fail-closed rules:
// - HTTPS only, host EXACTLY static.metricool.com (the only media host
//   evidenced in this repo; no subdomains, no trailing dot), no credentials
//   in the URL, no non-default port.
// - Redirects are followed manually (redirect: "manual"), at most
//   maxRedirects (default 3), and every Location is revalidated against the
//   same allowlist before it is requested. A redirect leaving the allowlist
//   is rejected without being fetched.
// - One total timeout (default 60s) covers every redirect hop plus reading
//   the body.
// - Size is capped per kind (image 10MB, video 50MB, matching
//   buffer-media.js): an over-limit Content-Length is rejected up front and
//   the body is read as a stream with a running count that aborts as soon
//   as the limit is exceeded, so an unbounded body is never buffered.
// - The path extension must match the kind (mp4 / jpg / jpeg / png) on the
//   initial URL and on every redirect target.
// - Content-Type must match the extension (image/jpeg, image/png,
//   video/mp4; parameters such as charset are ignored). One deliberate
//   exception: application/octet-stream is accepted because CDNs commonly
//   serve media that way, but only because the bytes still have to pass the
//   magic-byte check in validateBufferMedia before anything is returned.
//   A missing Content-Type or any other type (text/html, ...) is rejected.
// - Final validation reuses validateBufferMedia (magic bytes, size,
//   filename shape) before returning { bytes, filename }.
//
// Errors carry a fixed code in error.code and a generic message: the full
// URL, its query string and any upstream error text never leak into them.
// Codes: media_host_not_allowed, media_redirect_not_allowed,
// media_too_many_redirects, media_format_unsupported, media_too_large,
// media_content_type_invalid, media_magic_bytes_invalid, media_timeout,
// media_download_failed.

const ALLOWED_HOST = "static.metricool.com";
const LIMITS = { image: 10 * 1024 * 1024, video: 50 * 1024 * 1024 };
const EXTENSIONS = {
  image: { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png" },
  video: { ".mp4": "video/mp4" }
};
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_MAX_REDIRECTS = 3;

function mediaError(code, message) {
  const error = new Error(message);
  error.name = "MetricoolMediaResolverError";
  error.code = code;
  return error;
}

function parseAllowedUrl(value, code) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw mediaError(code, "URL de mídia inválida ou não permitida.");
  }
  // URL normalizes the default HTTPS port (443) to "", so any remaining
  // port is non-default. Hostname is lowercased/punycoded by URL, so the
  // exact comparison also rejects subdomains and trailing-dot hosts.
  if (url.protocol !== "https:" || url.hostname !== ALLOWED_HOST ||
      url.username || url.password || url.port) {
    throw mediaError(code, "URL de mídia inválida ou não permitida.");
  }
  return url;
}

function extensionOf(url) {
  const match = /(\.[A-Za-z0-9]+)$/.exec(url.pathname);
  return match ? match[1].toLowerCase() : null;
}

function requireMatchingExtension(url, kind) {
  const extension = extensionOf(url);
  const contentType = extension ? EXTENSIONS[kind][extension] : undefined;
  if (!contentType) {
    throw mediaError("media_format_unsupported",
      "Formato de mídia não suportado para este tipo de post.");
  }
  return { extension, contentType };
}

function sanitizeFilename(url, extension, sourceId) {
  let basename = url.pathname.split("/").pop() || "";
  try { basename = decodeURIComponent(basename); } catch { /* keep raw */ }
  let stem = basename.slice(0, basename.length - extension.length)
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/[-.]+$/, "")
    .replace(/^[-.]+/, "");
  if (!stem) {
    const safeSource = String(sourceId ?? "")
      .replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[-.]+|[-.]+$/g, "");
    stem = safeSource ? `metricool-${safeSource}` : "metricool-media";
  }
  const maxStem = 128 - extension.length;
  if (stem.length > maxStem) stem = stem.slice(0, maxStem).replace(/[-.]+$/, "");
  return `${stem}${extension}`;
}

async function cancelBody(response) {
  try { await response?.body?.cancel?.(); } catch { /* best effort */ }
}

export function createMetricoolMediaResolver({
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxRedirects = DEFAULT_MAX_REDIRECTS
} = {}) {
  if (typeof fetchImpl !== "function") {
    throw new TypeError("fetchImpl deve ser uma função.");
  }
  const timeout = Number.isFinite(timeoutMs) && timeoutMs > 0
    ? timeoutMs : DEFAULT_TIMEOUT_MS;
  const redirectLimit = Number.isInteger(maxRedirects) && maxRedirects >= 0
    ? maxRedirects : DEFAULT_MAX_REDIRECTS;

  return async function resolveMetricoolMedia({ post, media, channel } = {}) {
    const kind = media?.kind;
    if (kind !== "image" && kind !== "video") {
      throw mediaError("media_format_unsupported",
        "Formato de mídia não suportado para este tipo de post.");
    }
    const limit = LIMITS[kind];
    let url = parseAllowedUrl(media?.url, "media_host_not_allowed");
    let { extension, contentType: expectedContentType } =
      requireMatchingExtension(url, kind);

    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeout);

    const fail = (code, message) => { throw mediaError(code, message); };
    const rethrowAsDownloadFailure = error => {
      if (error?.code && String(error.code).startsWith("media_")) throw error;
      if (timedOut) {
        fail("media_timeout", "O download da mídia excedeu o tempo limite.");
      }
      fail("media_download_failed", "Não foi possível baixar a mídia.");
    };

    try {
      let response;
      for (let redirects = 0; ; redirects++) {
        try {
          response = await fetchImpl(url.href, {
            method: "GET",
            redirect: "manual",
            signal: controller.signal,
            headers: { Accept: `${expectedContentType}, application/octet-stream` }
          });
        } catch (error) {
          rethrowAsDownloadFailure(error);
        }
        if (!response || typeof response.status !== "number") {
          fail("media_download_failed", "Não foi possível baixar a mídia.");
        }
        if (!REDIRECT_STATUSES.has(response.status)) break;
        const location = response.headers?.get?.("location");
        await cancelBody(response);
        if (redirects >= redirectLimit) {
          fail("media_too_many_redirects",
            "O download da mídia excedeu o limite de redirecionamentos.");
        }
        if (!location) {
          fail("media_redirect_not_allowed",
            "Redirecionamento de mídia não permitido.");
        }
        let target;
        try {
          target = new URL(location, url);
        } catch {
          fail("media_redirect_not_allowed",
            "Redirecionamento de mídia não permitido.");
        }
        url = parseAllowedUrl(target.href, "media_redirect_not_allowed");
        ({ extension, contentType: expectedContentType } =
          requireMatchingExtension(url, kind));
      }

      if (response.status !== 200) {
        await cancelBody(response);
        fail("media_download_failed", "Não foi possível baixar a mídia.");
      }

      const rawContentType = response.headers?.get?.("content-type");
      const contentType = typeof rawContentType === "string"
        ? rawContentType.split(";")[0].trim().toLowerCase() : "";
      if (contentType !== expectedContentType &&
          contentType !== "application/octet-stream") {
        await cancelBody(response);
        fail("media_content_type_invalid",
          "Tipo de conteúdo da mídia não corresponde ao formato esperado.");
      }

      const rawLength = response.headers?.get?.("content-length");
      if (rawLength !== null && rawLength !== undefined) {
        if (!/^\d+$/.test(String(rawLength).trim())) {
          await cancelBody(response);
          fail("media_download_failed", "Não foi possível baixar a mídia.");
        }
        if (Number(rawLength) > limit) {
          await cancelBody(response);
          fail("media_too_large", "A mídia excede o tamanho máximo permitido.");
        }
      }

      const chunks = [];
      let total = 0;
      const push = chunk => {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += bytes.length;
        if (total > limit) {
          fail("media_too_large", "A mídia excede o tamanho máximo permitido.");
        }
        chunks.push(bytes);
      };
      try {
        const body = response.body;
        if (body && typeof body.getReader === "function") {
          const reader = body.getReader();
          try {
            for (;;) {
              const { done, value } = await reader.read();
              if (done) break;
              if (value?.length) push(value);
            }
          } catch (error) {
            try { await reader.cancel(); } catch { /* best effort */ }
            throw error;
          }
        } else if (body && typeof body[Symbol.asyncIterator] === "function") {
          for await (const chunk of body) {
            if (chunk?.length) push(chunk);
          }
        } else if (typeof response.arrayBuffer === "function") {
          // Fallback for fetch implementations without a streamable body;
          // the size check in push() still applies before returning.
          push(Buffer.from(await response.arrayBuffer()));
        } else {
          fail("media_download_failed", "Não foi possível baixar a mídia.");
        }
      } catch (error) {
        if (error?.code === "media_too_large") {
          controller.abort();
          throw error;
        }
        rethrowAsDownloadFailure(error);
      }

      const bytes = Buffer.concat(chunks, total);
      const filename = sanitizeFilename(url, extension, post?.sourceId);
      try {
        // organizationId only shapes this validation; the real organization
        // is validated again by the Buffer upload. The placeholder covers
        // callers that resolve media without a channel.
        validateBufferMedia({
          organizationId: channel?.organizationId || "metricool-media",
          filename, kind, bytes
        });
      } catch {
        fail("media_magic_bytes_invalid",
          "O conteúdo baixado não corresponde ao formato de mídia esperado.");
      }
      return { bytes, filename };
    } finally {
      clearTimeout(timer);
    }
  };
}
