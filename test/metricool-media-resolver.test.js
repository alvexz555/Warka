import test from "node:test";
import assert from "node:assert/strict";
import { createMetricoolMediaResolver } from "../server/metricool-media-resolver.js";
import {
  createMetricoolBufferTransfer,
  registerMetricoolBufferTransferRoute
} from "../server/metricool-buffer-transfer.js";

// All downloads are mocked; no test touches the network.

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1]);
const PNG = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.from("png-body")
]);
const MP4 = Buffer.from([0, 0, 0, 20, 102, 116, 121, 112, 105, 115, 111, 109, 0, 0, 0, 0]);
const IMAGE_LIMIT = 10 * 1024 * 1024;

const post = { sourceId: "457017101" };
const channel = { id: "ch-ig", organizationId: "org-1" };
const imageMedia = (...args) => ({
  url: args.length ? args[0] : "https://static.metricool.com/planner/202612/photo.jpg",
  kind: "image"
});
const videoMedia = (...args) => ({
  url: args.length ? args[0] : "https://static.metricool.com/planner/202612/reel.mp4",
  kind: "video"
});

function mediaResponse(bytes, contentType, extraHeaders = {}) {
  return new Response(bytes, {
    status: 200,
    headers: { ...(contentType ? { "content-type": contentType } : {}), ...extraHeaders }
  });
}

// Records every requested URL and delegates the response to `handler`.
function recordingFetch(handler) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    return handler(url, options, calls.length);
  };
  return { fetchImpl, calls };
}

async function assertMediaError(promise, code) {
  await assert.rejects(promise, error => {
    assert.equal(error.name, "MetricoolMediaResolverError");
    assert.equal(error.code, code);
    return true;
  });
}

test("downloads a JPEG and an MP4 from the allowlisted host", async () => {
  const { fetchImpl, calls } = recordingFetch(url =>
    url.endsWith(".mp4") ? mediaResponse(MP4, "video/mp4") : mediaResponse(JPEG, "image/jpeg"));
  const resolve = createMetricoolMediaResolver({ fetchImpl });

  const image = await resolve({ post, media: imageMedia(), channel });
  assert.deepEqual(image.bytes, JPEG);
  assert.equal(image.filename, "photo.jpg");

  const video = await resolve({ post, media: videoMedia(), channel });
  assert.deepEqual(video.bytes, MP4);
  assert.equal(video.filename, "reel.mp4");

  assert.equal(calls.length, 2);
  for (const call of calls) {
    assert.equal(call.options.method, "GET");
    assert.equal(call.options.redirect, "manual");
    assert.ok(call.options.signal instanceof AbortSignal);
  }
});

test("accepts PNG and a Content-Type with parameters", async () => {
  const { fetchImpl } = recordingFetch(() =>
    mediaResponse(PNG, "image/png; charset=binary"));
  const resolve = createMetricoolMediaResolver({ fetchImpl });
  const result = await resolve({
    post, channel,
    media: imageMedia("https://static.metricool.com/planner/graphic.png?token=abc")
  });
  assert.equal(result.filename, "graphic.png");
  assert.deepEqual(result.bytes, PNG);
});

test("rejects http, other hosts, subdomains, credentials and non-default ports without fetching", async () => {
  const { fetchImpl, calls } = recordingFetch(() => mediaResponse(JPEG, "image/jpeg"));
  const resolve = createMetricoolMediaResolver({ fetchImpl });
  const rejected = [
    "http://static.metricool.com/planner/photo.jpg",
    "https://evil.example/planner/photo.jpg",
    "https://cdn.static.metricool.com/planner/photo.jpg",
    "https://static.metricool.com.evil.example/planner/photo.jpg",
    "https://static.metricool.com./planner/photo.jpg",
    "https://user:secret@static.metricool.com/planner/photo.jpg",
    "https://static.metricool.com:8443/planner/photo.jpg",
    "not a url",
    undefined
  ];
  for (const url of rejected) {
    await assertMediaError(
      resolve({ post, media: imageMedia(url), channel }), "media_host_not_allowed");
  }
  assert.equal(calls.length, 0, "allowlist failures must never reach the network");
});

test("rejects an extension that does not match the kind", async () => {
  const { fetchImpl, calls } = recordingFetch(() => mediaResponse(MP4, "video/mp4"));
  const resolve = createMetricoolMediaResolver({ fetchImpl });
  await assertMediaError(resolve({
    post, channel, media: { url: "https://static.metricool.com/planner/reel.mp4", kind: "image" }
  }), "media_format_unsupported");
  await assertMediaError(resolve({
    post, channel, media: imageMedia("https://static.metricool.com/planner/photo.gif")
  }), "media_format_unsupported");
  await assertMediaError(resolve({
    post, channel, media: { url: "https://static.metricool.com/planner/photo.jpg", kind: "audio" }
  }), "media_format_unsupported");
  assert.equal(calls.length, 0);
});

test("follows a redirect that stays on the allowlisted host", async () => {
  const { fetchImpl, calls } = recordingFetch((_url, _options, attempt) =>
    attempt === 1
      ? new Response(null, { status: 302, headers: { location: "/planner/202612/final.jpg" } })
      : mediaResponse(JPEG, "image/jpeg"));
  const resolve = createMetricoolMediaResolver({ fetchImpl });
  const result = await resolve({ post, media: imageMedia(), channel });
  assert.equal(result.filename, "final.jpg");
  assert.equal(calls.length, 2);
  assert.equal(calls[1].url, "https://static.metricool.com/planner/202612/final.jpg");
});

test("rejects redirects leaving the allowlist without fetching them", async () => {
  for (const location of [
    "https://evil.example/photo.jpg",
    "http://static.metricool.com/planner/photo.jpg",
    "https://cdn.static.metricool.com/planner/photo.jpg",
    "https://user:secret@static.metricool.com/planner/photo.jpg",
    "https://static.metricool.com:8443/planner/photo.jpg"
  ]) {
    const { fetchImpl, calls } = recordingFetch(() =>
      new Response(null, { status: 302, headers: { location } }));
    const resolve = createMetricoolMediaResolver({ fetchImpl });
    await assertMediaError(
      resolve({ post, media: imageMedia(), channel }), "media_redirect_not_allowed");
    assert.equal(calls.length, 1, `redirect to ${location} must not be fetched`);
  }
});

test("rejects a redirect without Location and excess redirects", async () => {
  const missing = recordingFetch(() => new Response(null, { status: 302 }));
  await assertMediaError(
    createMetricoolMediaResolver({ fetchImpl: missing.fetchImpl })(
      { post, media: imageMedia(), channel }),
    "media_redirect_not_allowed");

  const looping = recordingFetch(() => new Response(null, {
    status: 302, headers: { location: "/planner/photo.jpg" }
  }));
  await assertMediaError(
    createMetricoolMediaResolver({ fetchImpl: looping.fetchImpl })(
      { post, media: imageMedia(), channel }),
    "media_too_many_redirects");
  assert.equal(looping.calls.length, 4, "initial request plus the default 3 redirects");
});

test("rejects an over-limit Content-Length before reading the body", async () => {
  const { fetchImpl } = recordingFetch(() => mediaResponse(JPEG, "image/jpeg", {
    "content-length": String(IMAGE_LIMIT + 1)
  }));
  const resolve = createMetricoolMediaResolver({ fetchImpl });
  await assertMediaError(
    resolve({ post, media: imageMedia(), channel }), "media_too_large");
});

test("aborts a streamed body that exceeds the limit without Content-Length", async () => {
  let cancelled = false;
  const chunk = new Uint8Array(6 * 1024 * 1024);
  chunk.set(JPEG);
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(chunk);
      controller.enqueue(chunk);
      controller.enqueue(chunk);
      controller.close();
    },
    cancel() { cancelled = true; }
  });
  const { fetchImpl } = recordingFetch(() => new Response(body, {
    status: 200, headers: { "content-type": "image/jpeg" }
  }));
  const resolve = createMetricoolMediaResolver({ fetchImpl });
  await assertMediaError(
    resolve({ post, media: imageMedia(), channel }), "media_too_large");
  assert.equal(cancelled, true, "the stream must be cancelled once over the limit");
});

test("rejects missing, generic and mismatched Content-Types", async () => {
  const cases = [
    mediaResponse(JPEG, null),
    mediaResponse(JPEG, "text/html"),
    mediaResponse(JPEG, "image/png"),
    mediaResponse(MP4, "image/jpeg")
  ];
  const medias = [imageMedia(), imageMedia(), imageMedia(), videoMedia()];
  for (let index = 0; index < cases.length; index++) {
    const { fetchImpl } = recordingFetch(() => cases[index]);
    const resolve = createMetricoolMediaResolver({ fetchImpl });
    await assertMediaError(
      resolve({ post, media: medias[index], channel }), "media_content_type_invalid");
  }
});

test("accepts application/octet-stream only when the magic bytes match", async () => {
  const good = recordingFetch(() => mediaResponse(JPEG, "application/octet-stream"));
  const result = await createMetricoolMediaResolver({ fetchImpl: good.fetchImpl })(
    { post, media: imageMedia(), channel });
  assert.deepEqual(result.bytes, JPEG);

  const bad = recordingFetch(() =>
    mediaResponse(Buffer.from("definitely not a jpeg"), "application/octet-stream"));
  await assertMediaError(
    createMetricoolMediaResolver({ fetchImpl: bad.fetchImpl })(
      { post, media: imageMedia(), channel }),
    "media_magic_bytes_invalid");
});

test("rejects bytes whose magic does not match the extension", async () => {
  const { fetchImpl } = recordingFetch(() => mediaResponse(PNG, "image/jpeg"));
  const resolve = createMetricoolMediaResolver({ fetchImpl });
  await assertMediaError(
    resolve({ post, media: imageMedia(), channel }), "media_magic_bytes_invalid");
});

test("non-200 and network failures become media_download_failed without leaking details", async () => {
  const notFound = recordingFetch(() => new Response("upstream secret body", { status: 404 }));
  await assert.rejects(
    createMetricoolMediaResolver({ fetchImpl: notFound.fetchImpl })(
      { post, media: imageMedia("https://static.metricool.com/planner/photo.jpg?sig=SECRET"), channel }),
    error => {
      assert.equal(error.code, "media_download_failed");
      assert.equal(error.message.includes("SECRET"), false);
      assert.equal(error.message.includes("static.metricool.com"), false);
      assert.equal(error.message.includes("upstream secret"), false);
      return true;
    });

  const network = recordingFetch(() => {
    throw new Error("connect failed for https://static.metricool.com/planner/photo.jpg?sig=SECRET");
  });
  await assert.rejects(
    createMetricoolMediaResolver({ fetchImpl: network.fetchImpl })(
      { post, media: imageMedia(), channel }),
    error => {
      assert.equal(error.code, "media_download_failed");
      assert.equal(error.message.includes("SECRET"), false);
      return true;
    });
});

test("a download that exceeds the total timeout becomes media_timeout", async () => {
  const fetchImpl = (_url, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => {
      const error = new Error("aborted");
      error.name = "AbortError";
      reject(error);
    }, { once: true });
  });
  const resolve = createMetricoolMediaResolver({ fetchImpl, timeoutMs: 20 });
  await assertMediaError(
    resolve({ post, media: imageMedia(), channel }), "media_timeout");
});

test("derives a safe filename and falls back to metricool-<sourceId>", async () => {
  const { fetchImpl } = recordingFetch(() => mediaResponse(JPEG, "image/jpeg"));
  const resolve = createMetricoolMediaResolver({ fetchImpl });

  const messy = await resolve({
    post, channel,
    media: imageMedia("https://static.metricool.com/planner/my%20photo%20(1).JPG")
  });
  assert.equal(messy.filename, "my-photo-1.jpg");
  assert.match(messy.filename, /^[A-Za-z0-9._-]+$/);

  const empty = await resolve({
    post, channel, media: imageMedia("https://static.metricool.com/planner/.jpg")
  });
  assert.equal(empty.filename, "metricool-457017101.jpg");

  const long = await resolve({
    post, channel,
    media: imageMedia(`https://static.metricool.com/planner/${"a".repeat(200)}.jpg`)
  });
  assert.equal(long.filename.length, 128);
  assert.ok(long.filename.endsWith(".jpg"));
});

// --- Integration with the transfer -------------------------------------------

const NOW = Date.parse("2026-12-11T15:00:00.000Z");
const args = { brandId: "8261900", start: "2026-12-09", end: "2026-12-31", timezone: "America/Sao_Paulo" };

function metricoolPayload(mediaUrl) {
  return { content: [{ type: "text", text: JSON.stringify({ data: [{
    id: 457017101,
    publicationDate: { dateTime: "2026-12-12T18:30:00", timezone: "America/Sao_Paulo" },
    text: "A BOLA NÃO PERDOA ERRO DE TEMPO.",
    providers: [{ network: "instagram", status: "PENDING", detailedStatus: "Pending" }],
    media: [mediaUrl],
    autoPublish: true,
    draft: false
  }] }) }] };
}

function fakeBuffer({ uploadImpl } = {}) {
  const calls = { upload: [], create: [] };
  const buffer = {
    async channels() {
      return { channels: [{ id: "ch-ig", name: "alvex.rise", displayName: "alvex.rise",
        service: "instagram", type: "profile", hasActiveMemberDevice: true,
        organizationId: "org-1" }] };
    },
    async scheduledPosts() { return { posts: [], truncated: false }; },
    async uploadMedia(input) {
      calls.upload.push(input);
      if (uploadImpl) return uploadImpl(input);
      return { asset: { id: "asset-1", kind: input.kind } };
    },
    async createPost(input, intentId) {
      calls.create.push({ input, intentId });
      return { post: { id: "buffer-1", text: input.text, dueAt: input.dueAt ?? null } };
    }
  };
  return { buffer, calls };
}

function transferWith(mediaUrl, mediaResolver, bufferOptions, extra = {}) {
  const fake = fakeBuffer(bufferOptions);
  const transfer = createMetricoolBufferTransfer({
    fetchMetricoolPosts: async () => metricoolPayload(mediaUrl),
    buffer: fake.buffer,
    mediaResolver,
    clock: () => NOW,
    ...extra
  });
  return { transfer, ...fake };
}

test("execute with a failing resolver is pending_manual with the code; createPost is never called", async () => {
  const { fetchImpl, calls: fetchCalls } = recordingFetch(() => mediaResponse(MP4, "video/mp4"));
  const resolve = createMetricoolMediaResolver({ fetchImpl });
  const { transfer, calls } = transferWith(
    "https://evil.example/planner/reel.mp4", resolve);
  const report = await transfer.run({ ...args, mode: "execute", force: true });
  assert.equal(report.items[0].status, "pending_manual");
  assert.equal(report.items[0].reason, "media_host_not_allowed");
  assert.equal(calls.create.length, 0);
  assert.equal(calls.upload.length, 0);
  assert.equal(fetchCalls.length, 0);
});

test("dry-run never downloads; execute downloads, uploads and transfers; re-run reuses the cache", async () => {
  const { fetchImpl, calls: fetchCalls } = recordingFetch(() => mediaResponse(MP4, "video/mp4"));
  const resolve = createMetricoolMediaResolver({ fetchImpl });
  const { transfer, calls } = transferWith(
    "https://static.metricool.com/planner/202612/reel.mp4", resolve);

  const dryRun = await transfer.run({ ...args });
  assert.equal(dryRun.items[0].status, "would_transfer");
  assert.equal(fetchCalls.length, 0, "dry-run must not download media");
  assert.equal(calls.upload.length, 0);
  assert.equal(calls.create.length, 0);

  const first = await transfer.run({ ...args, mode: "execute", force: true });
  assert.equal(first.items[0].status, "transferred");
  assert.equal(fetchCalls.length, 1);
  assert.equal(calls.upload.length, 1);
  assert.equal(calls.upload[0].filename, "reel.mp4");
  assert.equal(calls.upload[0].kind, "video");
  assert.deepEqual(calls.upload[0].bytes, MP4);
  assert.equal(calls.create.length, 1);
  assert.deepEqual(calls.create[0].input.asset, { id: "asset-1", kind: "video" });

  const second = await transfer.run({ ...args, mode: "execute", force: true });
  assert.equal(second.items[0].status, "transferred");
  assert.equal(fetchCalls.length, 1, "re-run must reuse the cached asset, not download again");
  assert.equal(calls.upload.length, 1, "re-run must not upload again");
});

test("a shared asset cache avoids a new download across transfer instances", async () => {
  const { fetchImpl, calls: fetchCalls } = recordingFetch(() => mediaResponse(MP4, "video/mp4"));
  const resolve = createMetricoolMediaResolver({ fetchImpl });
  const assetCache = new Map();
  const url = "https://static.metricool.com/planner/202612/reel.mp4";

  const first = transferWith(url, resolve, {}, { assetCache });
  await first.transfer.run({ ...args, mode: "execute", force: true });
  const second = transferWith(url, resolve, {}, { assetCache });
  const report = await second.transfer.run({ ...args, mode: "execute", force: true });

  assert.equal(report.items[0].status, "transferred");
  assert.equal(fetchCalls.length, 1);
  assert.equal(second.calls.upload.length, 0);
  assert.deepEqual(second.calls.create[0].input.asset, { id: "asset-1", kind: "video" });
});

test("a Buffer upload failure stays a generic failed item, not pending_manual", async () => {
  const { fetchImpl } = recordingFetch(() => mediaResponse(MP4, "video/mp4"));
  const resolve = createMetricoolMediaResolver({ fetchImpl });
  const { transfer, calls } = transferWith(
    "https://static.metricool.com/planner/202612/reel.mp4", resolve, {
      uploadImpl: async () => {
        const error = new Error("upstream detail");
        error.name = "BufferUpstreamError";
        throw error;
      }
    });
  const report = await transfer.run({ ...args, mode: "execute", force: true });
  assert.equal(report.items[0].status, "failed");
  assert.equal(report.items[0].reason, "BufferUpstreamError");
  assert.equal(calls.create.length, 0);
});

test("route re-execution reuses the cached asset across requests", async () => {
  const { fetchImpl, calls: fetchCalls } = recordingFetch(() => mediaResponse(MP4, "video/mp4"));
  const resolve = createMetricoolMediaResolver({ fetchImpl });
  const { buffer, calls } = fakeBuffer();
  const routes = new Map();
  const app = { post: (path, ...handlers) => routes.set(path, handlers) };
  registerMetricoolBufferTransferRoute({
    app,
    requireAdmin: (_req, _res, next) => next(),
    requireWriteProtection: (_req, _res, next) => next(),
    withMetricool: async (_req, res, operation) => res.json(await operation({
      listTools: async () => ({ tools: [{
        name: "getScheduledPosts",
        inputSchema: { type: "object",
          required: ["brandId", "fromDate", "toDate", "timezone"],
          properties: { brandId: { type: "string" }, fromDate: { type: "string" },
            toDate: { type: "string" }, timezone: { type: "string" },
            extendedRange: { type: "boolean" } } }
      }] })
    })),
    callTool: async () => metricoolPayload("https://static.metricool.com/planner/202612/reel.mp4"),
    buffer,
    mediaResolver: resolve,
    clock: () => NOW
  });
  const handler = routes.get("/api/transfer/metricool-buffer")[2];
  const response = () => ({
    statusCode: 200, set() { return this; },
    status(value) { this.statusCode = value; return this; },
    json(value) { this.body = value; return this; }
  });
  const body = { blog_id: "8261900", start: "2026-12-09", end: "2026-12-31",
    timezone: "America/Sao_Paulo", mode: "execute", force: true, confirmed: true };

  const first = response();
  await handler({ body }, first);
  assert.equal(first.body.summary.transferred, 1);
  const second = response();
  await handler({ body }, second);
  assert.equal(second.body.summary.transferred, 1);
  assert.equal(fetchCalls.length, 1, "second request must not download again");
  assert.equal(calls.upload.length, 1, "second request must not upload again");
  assert.equal(calls.create.length, 2);
});
