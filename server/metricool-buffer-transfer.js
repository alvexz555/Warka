import { createHash } from "node:crypto";
import { fetchScheduledPosts } from "./metricool-scheduled-posts.js";
import { validateScheduledPostsQuery } from "./metricool-tools.js";

// Metricool -> Buffer fallback transfer.
//
// Safety contract (same posture as the rest of the backend):
// - Dry-run is the default and never writes to Buffer (no upload, no post).
// - Execute requires an explicit human confirmation at the route layer and
//   still only creates Buffer posts; it never deletes or edits Metricool data.
// - Every Buffer write carries a deterministic idempotency key derived from
//   the source post, so re-running the transfer cannot create a duplicate
//   while the earlier copy still sits in the Buffer queue. The queue is
//   read before planning: an item whose copy was deleted from Buffer (e.g.
//   to recreate it in automatic mode after reconnecting a channel) becomes
//   transferable again instead of being suppressed forever by its intent.
// - An indeterminate Buffer result stops the batch for reconciliation; it is
//   never retried automatically.
// - Anything the current Buffer flow cannot represent faithfully (media
//   without resolved bytes, multiple media, unsupported channel flows) is
//   reported as pending_manual with a reason instead of being published
//   degraded or without its media.

const LIMIT_PATTERN = /account limit|limit reached|reached your|limite|quota|blocked|bloquead|20\s*\/\s*20/i;
const PUBLISHED_STATUSES = new Set(["PUBLISHED", "SENT", "POSTED", "SUCCESS", "COMPLETED"]);
const ERROR_STATUSES = new Set(["ERROR", "FAILED", "FAILURE", "REJECTED"]);
const TEXT_ONLY_SERVICES = new Set(["twitter", "mastodon", "threads", "bluesky", "linkedin", "substack"]);
const SERVICE_ALIASES = {
  instagram: ["instagram"],
  tiktok: ["tiktok"],
  youtube: ["youtube"],
  facebook: ["facebook"],
  twitter: ["twitter", "x"],
  threads: ["threads"],
  linkedin: ["linkedin"],
  pinterest: ["pinterest"],
  bluesky: ["bluesky"],
  mastodon: ["mastodon"],
  substack: ["substack"],
  googlebusiness: ["googlebusiness", "google_business", "gmb"]
};

function namedError(name, message) {
  const error = new Error(message);
  error.name = name;
  return error;
}

export function extractMetricoolPosts(payload) {
  if (!payload || typeof payload !== "object") return null;
  if (payload.isError === true) return null;
  let value = payload;
  if (value.structuredContent) value = value.structuredContent;
  else if (Array.isArray(value.content)) {
    const text = value.content.find(part => part?.type === "text" && typeof part.text === "string")?.text;
    if (!text) return null;
    try { value = JSON.parse(text); } catch { return null; }
  }
  if (Array.isArray(value)) return value;
  const find = (node, depth = 0) => {
    if (depth > 5 || !node || typeof node !== "object") return null;
    if (Array.isArray(node)) return node;
    for (const key of ["scheduledPosts", "scheduled_posts", "posts", "items", "data"]) {
      if (Array.isArray(node[key])) return node[key];
    }
    for (const key of ["data", "result"]) {
      const found = find(node[key], depth + 1);
      if (found) return found;
    }
    return null;
  };
  return find(value);
}

function isTimeZone(value) {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

// Convert a wall-clock dateTime in an IANA timezone to a UTC instant.
// Iterates the zone offset; ambiguous/nonexistent local times resolve to the
// instant the iteration converges to and are documented as a known limit.
export function localDateTimeToUtc(local, timeZone) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(local || "");
  if (!match || !isTimeZone(timeZone)) return null;
  const [, y, mo, d, h, mi, s] = match;
  const wallAsUtc = Date.UTC(+y, +mo - 1, +d, +h, +mi, +(s || 0));
  if (!Number.isFinite(wallAsUtc)) return null;
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23"
  });
  const offsetAt = timestamp => {
    const parts = Object.fromEntries(formatter.formatToParts(new Date(timestamp))
      .filter(part => part.type !== "literal").map(part => [part.type, part.value]));
    const localAsUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day,
      +parts.hour, +parts.minute, +parts.second);
    return localAsUtc - timestamp;
  };
  let utc = wallAsUtc - offsetAt(wallAsUtc);
  utc = wallAsUtc - offsetAt(utc);
  return Number.isFinite(utc) ? utc : null;
}

function mediaKind(url) {
  const path = String(url).split(/[?#]/)[0].toLowerCase();
  if (/\.mp4$/.test(path)) return "video";
  if (/\.jpe?g$/.test(path) || /\.png$/.test(path)) return "image";
  return "unsupported";
}

function normalizeMedia(raw) {
  const list = raw?.media ?? raw?.mediaFiles ?? raw?.attachments;
  if (list === undefined || list === null) return [];
  if (!Array.isArray(list)) return null;
  const media = [];
  for (const item of list) {
    const url = typeof item === "string" ? item
      : (typeof item?.url === "string" ? item.url : null);
    if (!url) return null;
    media.push({ url, kind: mediaKind(url) });
  }
  return media;
}

export function normalizeMetricoolPost(raw, { timezone: fallbackTimezone } = {}) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const sourceId = raw.id ?? raw.uuid;
  if (sourceId === undefined || sourceId === null || String(sourceId).trim() === "") return null;
  const text = [raw.text, raw.caption, raw.message, raw.content]
    .find(value => typeof value === "string" && value.trim());
  if (!text) return null;

  let dueAtMs = null;
  let timezone = fallbackTimezone;
  const publication = raw.publicationDate;
  if (publication && typeof publication === "object" && typeof publication.dateTime === "string") {
    timezone = typeof publication.timezone === "string" ? publication.timezone : fallbackTimezone;
    dueAtMs = localDateTimeToUtc(publication.dateTime.trim(), timezone);
    if (dueAtMs === null && /(?:Z|[+-]\d{2}:?\d{2})$/i.test(publication.dateTime.trim())) {
      dueAtMs = Date.parse(publication.dateTime.trim());
    }
  } else {
    const rawDate = [raw.scheduledAt, raw.publishAt, raw.dateTime, raw.date]
      .find(value => typeof value === "string" && value.trim());
    if (rawDate) dueAtMs = Date.parse(rawDate.trim());
  }
  if (!Number.isFinite(dueAtMs)) return null;

  const providersRaw = raw.providers ?? raw.networks ?? raw.channels;
  if (!Array.isArray(providersRaw) || !providersRaw.length) return null;
  const providers = [];
  for (const provider of providersRaw) {
    const network = typeof provider === "string" ? provider
      : (provider?.network || provider?.name || provider?.platform);
    if (typeof network !== "string" || !network.trim()) return null;
    providers.push({
      network: network.trim().toLowerCase(),
      status: typeof provider?.status === "string" ? provider.status.trim().toUpperCase() : "PENDING",
      detailedStatus: typeof provider?.detailedStatus === "string" ? provider.detailedStatus : "",
      error: typeof provider?.error === "string" ? provider.error
        : (typeof provider?.errorMessage === "string" ? provider.errorMessage : "")
    });
  }

  const media = normalizeMedia(raw);
  if (media === null) return null;

  return {
    sourceId: String(sourceId),
    uuid: typeof raw.uuid === "string" ? raw.uuid : null,
    text: text.trim(),
    firstCommentText: typeof raw.firstCommentText === "string" ? raw.firstCommentText : "",
    dueAt: new Date(dueAtMs).toISOString(),
    dueAtMs,
    timezone: timezone || null,
    providers,
    media,
    draft: raw.draft === true,
    autoPublish: raw.autoPublish !== false
  };
}

function providerLimitBlocked(provider) {
  return ERROR_STATUSES.has(provider.status) &&
    LIMIT_PATTERN.test(`${provider.detailedStatus} ${provider.error}`);
}

// Explicit fallback criterion. The transfer is "triggered" when either:
//  1. at least one provider failed with a limit/block error (the observed
//     Metricool account-limit failure mode), which also puts every future
//     PENDING post in the window at risk; or
//  2. the operator forces it (force=true) after human confirmation.
// Without a trigger, dry-run still reports the plan, but execute refuses to
// write unless forced. Unknown error text never counts as a limit block.
export function detectFallback(posts, { now = Date.now(), force = false } = {}) {
  const limitErrors = [];
  let futurePending = 0;
  for (const post of posts) {
    for (const provider of post.providers) {
      if (providerLimitBlocked(provider)) {
        limitErrors.push({ sourceId: post.sourceId, network: provider.network });
      }
      if (provider.status === "PENDING" && post.dueAtMs > now && !post.draft) futurePending++;
    }
  }
  const reasons = [];
  if (limitErrors.length) reasons.push("metricool_limit_or_block_error");
  if (limitErrors.length && futurePending) reasons.push("future_queue_at_risk");
  if (force) reasons.push("operator_forced");
  return {
    triggered: limitErrors.length > 0 || force,
    forced: Boolean(force),
    reasons,
    limitErrorCount: limitErrors.length,
    futurePendingCount: futurePending
  };
}

export function transferIntentId({ brandId, sourceId, network, dueAt, text }) {
  const digest = createHash("sha256")
    .update([brandId, sourceId, network, dueAt, text].join("\u0000"), "utf8")
    .digest("hex");
  return `mbt_${digest}`;
}

function resolveChannel(network, channels, channelMap) {
  const mapped = channelMap?.[network];
  if (mapped) {
    const found = channels.find(channel =>
      channel.id === mapped.channelId && channel.organizationId === mapped.organizationId);
    return found ? { channel: found } : { reason: "mapped_channel_unavailable" };
  }
  const aliases = SERVICE_ALIASES[network] || [network];
  const matches = channels.filter(channel =>
    aliases.includes(String(channel.service).toLowerCase()));
  if (matches.length === 1) return { channel: matches[0] };
  return { reason: matches.length ? "channel_mapping_ambiguous" : "channel_mapping_required" };
}

// Decide whether the existing Buffer flow can represent this target at all.
// Returns { schedulingType, needsMedia } or { reason } for pending_manual.
function planTarget(post, channel) {
  const service = String(channel.service).toLowerCase();
  const type = String(channel.type).toLowerCase();
  if (post.media.length > 1) return { reason: "multiple_media_unsupported" };
  if (post.media.length === 1 && post.media[0].kind === "unsupported") {
    return { reason: "media_format_unsupported" };
  }
  if (service === "instagram") {
    if (!["profile", "business"].includes(type)) return { reason: "instagram_channel_type_unsupported" };
    if (!post.media.length) return { reason: "instagram_requires_media" };
    if (type === "profile" && !channel.hasActiveMemberDevice) {
      return { reason: "notification_requires_active_device" };
    }
    return { schedulingType: type === "profile" ? "notification" : "automatic", needsMedia: true };
  }
  if (TEXT_ONLY_SERVICES.has(service)) {
    if (post.media.length) return { reason: "media_not_supported_for_channel" };
    return { schedulingType: "automatic", needsMedia: false };
  }
  // TikTok/YouTube/Facebook/Pinterest/etc. need assets and/or service
  // metadata the current Buffer create flow does not send; fail closed.
  return { reason: "channel_flow_unsupported" };
}

export function createMetricoolBufferTransfer({
  fetchMetricoolPosts,
  buffer,
  mediaResolver = null,
  clock = () => Date.now(),
  assetCache = new Map()
} = {}) {
  if (typeof fetchMetricoolPosts !== "function") {
    throw namedError("TransferConfigError", "fetchMetricoolPosts é obrigatório.");
  }
  if (!buffer || typeof buffer.channels !== "function" || typeof buffer.createPost !== "function") {
    throw namedError("TransferConfigError", "Integração Buffer inválida.");
  }
  if (!(assetCache instanceof Map)) {
    throw namedError("TransferConfigError", "assetCache deve ser um Map.");
  }
  // Cache uploaded assets per source media so a re-run reuses the same asset
  // id (no new download/upload) and the Buffer idempotency fingerprint stays
  // stable. The route shares one cache across requests; the organization is
  // part of the key because an asset belongs to the organization it was
  // uploaded to. Bounded FIFO so a long-lived process cannot grow it forever.

  async function resolveAsset(post, channel) {
    const media = post.media[0];
    const cacheKey = `${channel.organizationId}\u0000${post.sourceId}\u0000${media.url}`;
    if (assetCache.has(cacheKey)) return assetCache.get(cacheKey);
    if (typeof mediaResolver !== "function") return null;
    const resolved = await mediaResolver({ post, media, channel });
    if (!resolved) return null;
    let asset = null;
    if (resolved.asset?.id && ["image", "video"].includes(resolved.asset.kind)) {
      asset = { id: resolved.asset.id, kind: resolved.asset.kind };
    } else if (Buffer.isBuffer(resolved.bytes) && typeof buffer.uploadMedia === "function") {
      const uploaded = await buffer.uploadMedia({
        organizationId: channel.organizationId,
        filename: resolved.filename,
        kind: media.kind,
        bytes: resolved.bytes
      });
      asset = uploaded.asset;
    }
    if (asset) {
      if (assetCache.size >= 1000) assetCache.delete(assetCache.keys().next().value);
      assetCache.set(cacheKey, asset);
    }
    return asset;
  }

  async function run({ brandId, start, end, timezone, mode = "dry-run", force = false, channelMap = null }) {
    if (!["dry-run", "execute"].includes(mode)) {
      throw namedError("TransferInvalidInputError", "mode deve ser dry-run ou execute.");
    }
    const now = clock();
    const payload = await fetchMetricoolPosts({ brandId, start, end, timezone });
    const rawPosts = extractMetricoolPosts(payload?.result ?? payload);
    if (!rawPosts) {
      throw namedError("TransferSourceInvalidError",
        "A resposta do Metricool não contém uma lista de posts reconhecível.");
    }
    const posts = [];
    const items = [];
    for (const raw of rawPosts) {
      const post = normalizeMetricoolPost(raw, { timezone });
      if (!post) {
        items.push({ sourceId: String(raw?.id ?? raw?.uuid ?? "unknown"), network: null,
          status: "pending_manual", reason: "source_post_unrecognized",
          textPreview: null, mediaKind: null, mediaCount: 0 });
      } else posts.push(post);
    }

    const fallback = detectFallback(posts, { now, force });
    let channels = [];
    let channelsError = null;
    try {
      channels = (await buffer.channels()).channels;
    } catch {
      channelsError = "buffer_channels_unavailable";
    }
    // Read the current Buffer queue once so both dry-run and execute reflect
    // reality: copies deleted from Buffer are transferable again, copies
    // still queued are reported instead of duplicated. A failed or
    // truncated read fails closed per item (pending_manual), never creates.
    let queuePosts = null;
    let queueError = null;
    if (!channelsError) {
      try {
        if (typeof buffer.scheduledPosts !== "function") throw new Error("queue read unavailable");
        const queue = await buffer.scheduledPosts();
        if (!Array.isArray(queue?.posts) || queue.truncated) throw new Error("queue read incomplete");
        queuePosts = queue.posts;
      } catch {
        queueError = "buffer_queue_unavailable";
      }
    }
    const queuedCopy = (post, channel) => queuePosts?.find(entry => {
      if (typeof entry?.text !== "string" || entry.text.trim() !== post.text) return false;
      const sameChannel = entry.channel?.id
        ? entry.channel.id === channel.id
        : String(entry.channel?.service || "").toLowerCase() ===
            String(channel.service).toLowerCase() &&
          entry.channel?.name === channel.name;
      if (!sameChannel) return false;
      // Future posts were scheduled for an exact instant; past-due posts
      // went to the queue with a Buffer-assigned slot, so any queued copy
      // of the same text on the channel counts for those.
      return post.dueAtMs <= now || Date.parse(entry.dueAt) === post.dueAtMs;
    }) || null;

    let stopped = false;
    for (const post of posts) {
      for (const provider of post.providers) {
        const base = { sourceId: post.sourceId, network: provider.network, dueAt: post.dueAt,
          textPreview: post.text.split("\n")[0].trim().slice(0, 120),
          mediaKind: post.media[0]?.kind || null, mediaCount: post.media.length };
        if (post.draft) { items.push({ ...base, status: "skipped", reason: "draft" }); continue; }
        if (PUBLISHED_STATUSES.has(provider.status)) {
          items.push({ ...base, status: "skipped", reason: "already_published" }); continue;
        }
        const limitBlocked = providerLimitBlocked(provider);
        const futurePending = provider.status === "PENDING" && post.dueAtMs > now;
        const pastPending = provider.status === "PENDING" && post.dueAtMs <= now;
        if (!limitBlocked && !futurePending && !pastPending) {
          items.push({ ...base, status: "skipped", reason: "provider_not_transferable" }); continue;
        }
        if (channelsError) {
          items.push({ ...base, status: "pending_manual", reason: channelsError }); continue;
        }
        const { channel, reason: channelReason } = resolveChannel(provider.network, channels, channelMap);
        if (!channel) {
          items.push({ ...base, status: "pending_manual", reason: channelReason }); continue;
        }
        const plan = planTarget(post, channel);
        if (plan.reason) {
          items.push({ ...base, status: "pending_manual", reason: plan.reason,
            channelId: channel.id }); continue;
        }
        const intentId = transferIntentId({
          brandId, sourceId: post.sourceId, network: provider.network,
          dueAt: post.dueAt, text: post.text
        });
        const planned = {
          ...base, channelId: channel.id, organizationId: channel.organizationId,
          schedulingType: plan.schedulingType, intentId,
          mediaKind: post.media[0]?.kind || null
        };
        if (queueError) {
          items.push({ ...planned, status: "pending_manual", reason: queueError });
          continue;
        }
        const existing = queuedCopy(post, channel);
        if (existing) {
          items.push({ ...planned, status: "skipped", reason: "already_in_buffer_queue",
            bufferPostId: existing.id });
          continue;
        }
        if (mode === "dry-run") {
          items.push({ ...planned, status: plan.needsMedia && typeof mediaResolver !== "function"
            ? "pending_manual" : "would_transfer",
            ...(plan.needsMedia && typeof mediaResolver !== "function"
              ? { reason: "media_bytes_unavailable" } : {}) });
          continue;
        }
        if (!fallback.triggered) {
          items.push({ ...planned, status: "skipped", reason: "fallback_not_triggered" });
          continue;
        }
        if (stopped) {
          items.push({ ...planned, status: "skipped", reason: "batch_stopped_after_indeterminate" });
          continue;
        }
        try {
          let asset;
          if (plan.needsMedia) {
            asset = await resolveAsset(post, channel);
            if (!asset) {
              items.push({ ...planned, status: "pending_manual", reason: "media_bytes_unavailable" });
              continue;
            }
          }
          const input = {
            organizationId: channel.organizationId,
            channelId: channel.id,
            text: post.text,
            schedulingType: plan.schedulingType,
            ...(post.dueAtMs > now
              ? { mode: "customScheduled", dueAt: post.dueAt }
              : { mode: "addToQueue" }),
            ...(asset ? { asset } : {})
          };
          const result = await buffer.createPost(input, intentId);
          items.push({ ...planned, status: "transferred", bufferPostId: result.post.id });
        } catch (error) {
          if (typeof error?.code === "string" && /^media_[a-z0-9_]+$/.test(error.code)) {
            // Media resolution failed closed (allowlist, size, type, ...):
            // never publish without the media and never call it a generic
            // failure; the fixed code is the pending_manual reason.
            items.push({ ...planned, status: "pending_manual", reason: error.code });
          } else if (error?.name === "BufferQueueVerificationError") {
            items.push({ ...planned, status: "pending_manual", reason: "buffer_queue_unavailable" });
          } else if (error?.name === "BufferWriteIndeterminateError") {
            stopped = true;
            items.push({ ...planned, status: "indeterminate", reason: "write_result_indeterminate" });
          } else {
            items.push({ ...planned, status: "failed",
              reason: typeof error?.name === "string" ? error.name : "transfer_failed" });
          }
        }
      }
    }

    const summary = {};
    for (const item of items) summary[item.status] = (summary[item.status] || 0) + 1;
    return { mode, fallback, summary, items };
  }

  return { run };
}

export function validateTransferInput(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { error: "invalid_transfer_input" };
  }
  const allowed = new Set(["blog_id", "start", "end", "timezone", "extendedRange",
    "mode", "force", "confirmed", "channelMap"]);
  if (Object.keys(body).some(key => !allowed.has(key))) return { error: "invalid_transfer_input" };
  const query = {
    blog_id: body.blog_id, start: body.start, end: body.end, timezone: body.timezone,
    ...(body.extendedRange !== undefined
      ? { extendedRange: body.extendedRange === true ? "true" : body.extendedRange === false ? "false" : body.extendedRange }
      : {})
  };
  const { value, error } = validateScheduledPostsQuery(query);
  if (error) return { error: "invalid_transfer_input" };
  const mode = body.mode === undefined ? "dry-run" : body.mode;
  if (!["dry-run", "execute"].includes(mode)) return { error: "invalid_transfer_input" };
  if (body.force !== undefined && typeof body.force !== "boolean") {
    return { error: "invalid_transfer_input" };
  }
  if (mode === "execute" && body.confirmed !== true) return { error: "confirmation_required" };
  let channelMap = null;
  if (body.channelMap !== undefined) {
    if (!body.channelMap || typeof body.channelMap !== "object" || Array.isArray(body.channelMap)) {
      return { error: "invalid_transfer_input" };
    }
    channelMap = {};
    for (const [network, target] of Object.entries(body.channelMap)) {
      if (!/^[a-z_]{2,32}$/.test(network) || !target || typeof target !== "object" ||
          typeof target.organizationId !== "string" || !target.organizationId.trim() ||
          target.organizationId.length > 256 ||
          typeof target.channelId !== "string" || !target.channelId.trim() ||
          target.channelId.length > 256 ||
          Object.keys(target).some(key => !["organizationId", "channelId"].includes(key))) {
        return { error: "invalid_transfer_input" };
      }
      channelMap[network] = {
        organizationId: target.organizationId.trim(), channelId: target.channelId.trim()
      };
    }
  }
  return { value: { ...value, mode, force: body.force === true, channelMap } };
}

// Route wiring. `withMetricool(req, res, operation)` owns the MCP session and
// its error responses, exactly like the scheduled-posts route; the transfer
// itself is built per request with the session client bound in.
export function registerMetricoolBufferTransferRoute({
  app, requireAdmin, requireWriteProtection, withMetricool, callTool, buffer,
  mediaResolver = null, clock, memoryLog = null
}) {
  // One asset cache for the life of the route, shared across requests, so
  // re-running execute reuses the uploaded asset instead of downloading and
  // uploading the same media again (and keeps the idempotency fingerprint
  // stable). The transfer itself is still built per request because the
  // Metricool client is session-bound.
  const assetCache = new Map();
  app.post("/api/transfer/metricool-buffer", requireAdmin, requireWriteProtection, (req, res) => {
    res.set("Cache-Control", "no-store, no-cache, must-revalidate");
    res.set("Pragma", "no-cache");
    res.set("Referrer-Policy", "no-referrer");
    const { value, error } = validateTransferInput(req.body || {});
    if (error) return res.status(400).json({ error });
    return withMetricool(req, res, client => {
      const transfer = createMetricoolBufferTransfer({
        buffer,
        mediaResolver,
        clock,
        assetCache,
        fetchMetricoolPosts: args => fetchScheduledPosts(client, { ...args, extendedRange: value.extendedRange }, callTool)
      });
      return transfer.run(value).then(result => { memoryLog?.({ actor: 'warka', action: 'transfer.execute', status: value.confirmed ? 'ok' : 'dry_run', detail: {} }); return result; });
    });
  });
}
