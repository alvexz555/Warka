import { fetchScheduledPosts } from "./metricool-scheduled-posts.js";
import { validateScheduledPostsQuery } from "./metricool-tools.js";

const SERVICE_BY_NETWORK = Object.freeze({
  twitter: "twitter",
  x: "twitter",
  facebook: "facebook",
  instagram: "instagram",
  linkedin: "linkedin",
  pinterest: "pinterest",
  youtube: "youtube",
  tiktok: "tiktok",
  bluesky: "bluesky",
  threads: "threads",
  gmb: "googlebusiness",
  googlebusiness: "googlebusiness"
});
const POST_LIST_KEYS = new Set(["posts", "scheduledPosts", "scheduled_posts"]);
const isRecord = value => Boolean(value && typeof value === "object" && !Array.isArray(value));
const resemblesPost = value => isRecord(value) && ["id", "uuid", "text", "publicationDate"].some(key => Object.hasOwn(value, key));

function parseText(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return null;
  try { return JSON.parse(trimmed); } catch { return null; }
}

function findPosts(value, depth = 0) {
  if (depth > 8 || value == null) return null;
  if (typeof value === "string") return findPosts(parseText(value), depth + 1);
  if (Array.isArray(value)) {
    if (value.length > 0 && value.every(resemblesPost)) return value;
    for (const item of value) {
      const found = findPosts(item, depth + 1);
      if (found) return found;
    }
    return null;
  }
  if (!isRecord(value)) return null;
  for (const key of [...POST_LIST_KEYS, "items", "data", "result", "structuredContent", "content", "text"]) {
    if (!Object.hasOwn(value, key)) continue;
    const candidate = value[key];
    if (POST_LIST_KEYS.has(key) && Array.isArray(candidate) &&
      (candidate.length === 0 || candidate.every(resemblesPost))) return candidate;
    const found = findPosts(candidate, depth + 1);
    if (found) return found;
  }
  return null;
}

export function extractMetricoolScheduledPosts(result) {
  const posts = findPosts(result);
  if (!posts) {
    const error = new Error("A resposta de posts agendados do Metricool não tem um formato reconhecido.");
    error.name = "MetricoolPreviewSchemaError";
    throw error;
  }
  return posts;
}

function validTimezone(value) {
  if (typeof value !== "string" || value.length > 64) return false;
  try { new Intl.DateTimeFormat("en-US", { timeZone: value }); return true; }
  catch { return false; }
}

function validDateTime(value) {
  if (typeof value !== "string") return false;
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})?$/);
  if (!match) return false;
  const [, year, month, day, hour, minute, second = "00"] = match;
  const date = new Date(`${year}-${month}-${day}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === `${year}-${month}-${day}` &&
    Number(hour) <= 23 && Number(minute) <= 59 && Number(second) <= 59 && Number.isFinite(Date.parse(value));
}

function summarizeMedia(post) {
  if (!Object.hasOwn(post, "media") || post.media == null) {
    return { present: false, itemCount: 0, bytesAvailable: false, transfer: "not_needed" };
  }
  if (!Array.isArray(post.media)) {
    return { present: true, itemCount: null, bytesAvailable: false, transfer: "blocked_unrecognized_media_metadata" };
  }
  return {
    present: post.media.length > 0,
    itemCount: post.media.length,
    bytesAvailable: false,
    transfer: post.media.length ? "blocked_original_bytes_required" : "not_needed"
  };
}

function bufferTargets(providers, channels) {
  return providers.map(provider => {
    const network = typeof provider?.network === "string" ? provider.network.toLowerCase() : "";
    const service = SERVICE_BY_NETWORK[network] || null;
    const matches = service ? channels.filter(channel => channel.service?.toLowerCase() === service) : [];
    return {
      sourceNetwork: network || null,
      bufferService: service,
      channels: matches.map(channel => ({
        id: channel.id,
        name: channel.displayName || channel.name,
        organizationId: channel.organizationId,
        service: channel.service,
        type: channel.type
      }))
    };
  });
}

export function buildReadOnlyPreview(posts, channels, { bufferAvailable = true } = {}) {
  return {
    mode: "read_only_preview",
    writeEnabled: false,
    bufferAvailable,
    posts: posts.map((post, index) => {
      const sourceId = typeof post.uuid === "string" ? post.uuid : typeof post.id === "string" ? post.id : null;
      const publicationDate = isRecord(post.publicationDate) ? post.publicationDate : null;
      const scheduleValid = validDateTime(publicationDate?.dateTime) && validTimezone(publicationDate?.timezone);
      const providers = Array.isArray(post.providers) ? post.providers : [];
      const media = summarizeMedia(post);
      return {
        sourceId,
        text: typeof post.text === "string" ? post.text : null,
        publicationDate: scheduleValid
          ? { dateTime: publicationDate.dateTime, timezone: publicationDate.timezone }
          : publicationDate,
        scheduleValid,
        providers: providers.map(item => ({ network: typeof item?.network === "string" ? item.network : null })),
        destinations: bufferAvailable ? bufferTargets(providers, channels) : [],
        media,
        previewIndex: index,
        blockers: [
          "This endpoint never creates or schedules a Buffer post.",
          ...(sourceId ? [] : ["Metricool did not provide a stable post identifier."]),
          ...(scheduleValid ? [] : ["The source date or IANA timezone is missing or invalid."]),
          ...(media.transfer === "blocked_original_bytes_required" ? ["Media URLs are not fetched; original file bytes and a verified transfer method are required."] : []),
          ...(media.transfer === "blocked_unrecognized_media_metadata" ? ["Media metadata is not recognized and cannot be transferred safely."] : []),
          ...(providers.length ? [] : ["Metricool did not provide destination networks."])
        ]
      };
    })
  };
}

export function registerMetricoolBufferPreviewRoute({ app, requireAdmin, withMetricool, callTool, buffer }) {
  app.get("/api/metricool/buffer-preview", requireAdmin, (req, res) => {
    const { value, error } = validateScheduledPostsQuery(req.query || {});
    if (error) return res.status(400).json({ error });
    return withMetricool(req, res, async client => {
      const source = await fetchScheduledPosts(client, value, callTool);
      const posts = extractMetricoolScheduledPosts(source.result);
      let channels = [];
      let bufferAvailable = false;
      try {
        const result = await buffer.channels();
        channels = Array.isArray(result?.channels) ? result.channels : [];
        bufferAvailable = true;
      } catch {
        // Keep the source preview, but never imply that a destination was verified.
      }
      return {
        ...buildReadOnlyPreview(posts, channels, { bufferAvailable }),
        source: { tool: source.tool, brandId: value.brandId, start: value.start, end: value.end, timezone: value.timezone }
      };
    });
  });
}
