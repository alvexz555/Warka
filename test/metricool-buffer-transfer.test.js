import test from "node:test";
import assert from "node:assert/strict";
import {
  createMetricoolBufferTransfer,
  detectFallback,
  extractMetricoolPosts,
  localDateTimeToUtc,
  normalizeMetricoolPost,
  registerMetricoolBufferTransferRoute,
  transferIntentId,
  validateTransferInput
} from "../server/metricool-buffer-transfer.js";

const NOW = Date.parse("2026-12-11T15:00:00.000Z");
const clock = () => NOW;
const args = { brandId: "8261900", start: "2026-12-09", end: "2026-12-31", timezone: "America/Sao_Paulo" };

function metricoolPost(overrides = {}) {
  return {
    id: 457017101,
    uuid: "-123",
    publicationDate: { dateTime: "2026-12-12T18:30:00", timezone: "America/Sao_Paulo" },
    text: "A BOLA NÃO PERDOA ERRO DE TEMPO.",
    firstCommentText: "",
    providers: [{ network: "instagram", status: "PENDING", detailedStatus: "Pending" }],
    media: ["https://static.metricool.com/planner/202612/8261900-file-1.mp4"],
    autoPublish: true,
    draft: false,
    ...overrides
  };
}

function payload(posts) {
  return { content: [{ type: "text", text: JSON.stringify({ data: posts }) }] };
}

function fakeBuffer({ channels, createImpl, queueImpl } = {}) {
  const calls = { channels: 0, create: [], upload: [], scheduled: 0 };
  const intents = new Map();
  const queue = [];
  const buffer = {
    async channels() {
      calls.channels++;
      return { channels: channels ?? [
        { id: "ch-ig", name: "alvex.rise", displayName: "alvex.rise", service: "instagram",
          type: "profile", hasActiveMemberDevice: true, organizationId: "org-1" },
        { id: "ch-threads", name: "alvex.rise", displayName: "alvex.rise", service: "threads",
          type: "profile", hasActiveMemberDevice: true, organizationId: "org-1" }
      ] };
    },
    async scheduledPosts() {
      calls.scheduled++;
      if (queueImpl) return queueImpl(queue);
      return { posts: queue.map(post => ({ ...post })), truncated: false };
    },
    async uploadMedia(input) {
      calls.upload.push(input);
      return { asset: { id: "asset-1", kind: input.kind } };
    },
    async createPost(input, intentId) {
      calls.create.push({ input, intentId });
      if (createImpl) return createImpl(input, intentId, calls.create.length);
      // Simulate the real idempotency store with queue verification: same
      // intent returns the prior result only while that post still exists
      // in the queue; a deleted copy is recreated under the same intent.
      const fingerprint = JSON.stringify(input);
      if (intents.has(intentId)) {
        const prior = intents.get(intentId);
        if (queue.some(post => post.id === prior.result.post.id)) {
          assert.equal(prior.fingerprint, fingerprint);
          return prior.result;
        }
      }
      const result = { post: { id: `buffer-${calls.create.length}`, text: input.text,
        dueAt: input.dueAt ?? "2026-12-13T21:00:00.000Z" } };
      intents.set(intentId, { fingerprint, result });
      const channel = (channels ?? []).find(entry => entry.id === input.channelId) ||
        { id: input.channelId, name: "alvex.rise", service: "instagram" };
      queue.push({ id: result.post.id, text: input.text, dueAt: result.post.dueAt,
        channel: { id: channel.id, name: channel.name, service: channel.service } });
      return result;
    }
  };
  return { buffer, calls, intents, queue };
}

function transferWith(posts, bufferOptions, extra = {}) {
  const fake = fakeBuffer(bufferOptions);
  const transfer = createMetricoolBufferTransfer({
    fetchMetricoolPosts: async () => payload(posts),
    buffer: fake.buffer,
    clock,
    ...extra
  });
  return { transfer, ...fake };
}

const limitErrorPost = () => metricoolPost({
  id: 457016859,
  publicationDate: { dateTime: "2026-12-09T10:00:00", timezone: "America/Sao_Paulo" },
  providers: [{ network: "threads", status: "ERROR",
    detailedStatus: "You have reached your Metricool account limit." }],
  media: []
});

test("normalizes the documented Metricool shape and converts local time to UTC", () => {
  const post = normalizeMetricoolPost(metricoolPost(), { timezone: "America/Sao_Paulo" });
  assert.equal(post.sourceId, "457017101");
  assert.equal(post.dueAt, "2026-12-12T21:30:00.000Z");
  assert.equal(post.media[0].kind, "video");
  assert.equal(post.providers[0].network, "instagram");
  assert.equal(localDateTimeToUtc("2026-12-12T18:30:00", "America/Sao_Paulo"),
    Date.parse("2026-12-12T21:30:00.000Z"));
  assert.equal(normalizeMetricoolPost({ id: 1 }), null);
  assert.equal(extractMetricoolPosts({ content: [{ type: "text", text: "not json" }] }), null);
});

test("detects limit/block fallback and future queue at risk, not unknown errors", () => {
  const posts = [limitErrorPost(), metricoolPost()]
    .map(raw => normalizeMetricoolPost(raw, { timezone: "America/Sao_Paulo" }));
  const detected = detectFallback(posts, { now: NOW });
  assert.equal(detected.triggered, true);
  assert.deepEqual(detected.reasons, ["metricool_limit_or_block_error", "future_queue_at_risk"]);
  assert.equal(detected.limitErrorCount, 1);
  assert.equal(detected.futurePendingCount, 1);

  const unknown = [normalizeMetricoolPost(metricoolPost({
    providers: [{ network: "threads", status: "ERROR", detailedStatus: "Something odd" }], media: []
  }), { timezone: "America/Sao_Paulo" })];
  assert.equal(detectFallback(unknown, { now: NOW }).triggered, false);
  assert.equal(detectFallback(unknown, { now: NOW, force: true }).triggered, true);
});

test("dry-run reports the plan and never writes to Buffer", async () => {
  const { transfer, calls } = transferWith([limitErrorPost(), metricoolPost()], {}, {
    mediaResolver: async () => ({ asset: { id: "asset-1", kind: "video" } })
  });
  const report = await transfer.run({ ...args });
  assert.equal(report.mode, "dry-run");
  assert.equal(report.fallback.triggered, true);
  assert.equal(report.summary.would_transfer, 2);
  assert.equal(calls.create.length, 0);
  assert.equal(calls.upload.length, 0);
  const ig = report.items.find(item => item.network === "instagram");
  assert.equal(ig.schedulingType, "notification");
  assert.match(ig.intentId, /^mbt_[0-9a-f]{64}$/);
  // Detalhes revisáveis: legenda e mídia acompanham cada item da simulação.
  assert.equal(ig.textPreview, "A BOLA NÃO PERDOA ERRO DE TEMPO.");
  assert.equal(ig.mediaKind, "video");
  assert.equal(ig.mediaCount, 1);
  assert.ok(report.items.every(item => "textPreview" in item && "mediaKind" in item));
});

test("execute creates once; re-running with the same intent does not duplicate", async () => {
  const { transfer, calls, intents } = transferWith([limitErrorPost(), metricoolPost()], {}, {
    mediaResolver: async () => ({ asset: { id: "asset-1", kind: "video" } })
  });
  const first = await transfer.run({ ...args, mode: "execute" });
  assert.equal(first.summary.transferred, 2);
  const second = await transfer.run({ ...args, mode: "execute" });
  assert.equal(second.summary.skipped, 2, "copies still queued are not duplicated");
  assert.ok(second.items.every(item => item.reason === "already_in_buffer_queue"));
  assert.equal(intents.size, 2, "only two upstream posts may exist");
  assert.deepEqual(
    second.items.map(item => item.bufferPostId).sort(),
    first.items.map(item => item.bufferPostId).sort()
  );
  const igInput = calls.create.find(call => call.input.channelId === "ch-ig").input;
  assert.equal(igInput.mode, "customScheduled");
  assert.equal(igInput.dueAt, "2026-12-12T21:30:00.000Z");
  assert.deepEqual(igInput.asset, { id: "asset-1", kind: "video" });
  const pastInput = calls.create.find(call => call.input.channelId === "ch-threads").input;
  assert.equal(pastInput.mode, "addToQueue", "past-due limit error goes to the Buffer queue");
  assert.equal(Object.hasOwn(pastInput, "dueAt"), false);
});

test("intent id is deterministic per source post and target network", () => {
  const base = { brandId: "8261900", sourceId: "1", network: "instagram",
    dueAt: "2026-12-12T21:30:00.000Z", text: "oi" };
  assert.equal(transferIntentId(base), transferIntentId({ ...base }));
  assert.notEqual(transferIntentId(base), transferIntentId({ ...base, network: "threads" }));
  assert.match(transferIntentId(base), /^[A-Za-z0-9._:-]{16,128}$/);
});

test("already published and draft providers are skipped", async () => {
  const { transfer, calls } = transferWith([
    metricoolPost({ id: 1, providers: [{ network: "threads", status: "PUBLISHED", detailedStatus: "Published" }], media: [] }),
    metricoolPost({ id: 2, draft: true, providers: [{ network: "threads", status: "PENDING", detailedStatus: "Pending" }], media: [] })
  ]);
  const report = await transfer.run({ ...args, mode: "execute", force: true });
  assert.deepEqual(report.items.map(item => item.reason), ["already_published", "draft"]);
  assert.equal(calls.create.length, 0);
});

test("execute without a fallback trigger writes nothing unless forced", async () => {
  const post = metricoolPost({
    providers: [{ network: "threads", status: "PENDING", detailedStatus: "Pending" }], media: []
  });
  const { transfer, calls } = transferWith([post]);
  const report = await transfer.run({ ...args, mode: "execute" });
  assert.equal(report.fallback.triggered, false);
  assert.equal(report.items[0].reason, "fallback_not_triggered");
  assert.equal(calls.create.length, 0);
  const forced = await transfer.run({ ...args, mode: "execute", force: true });
  assert.equal(forced.summary.transferred, 1);
});

test("indeterminate Buffer result is not retried and stops the batch", async () => {
  let attempts = 0;
  const { transfer, calls } = transferWith([limitErrorPost(),
    metricoolPost({ id: 3, providers: [{ network: "threads", status: "PENDING", detailedStatus: "Pending" }], media: [] })
  ], {
    createImpl: async () => {
      attempts++;
      const error = new Error("upstream detail that must not leak");
      error.name = "BufferWriteIndeterminateError";
      throw error;
    }
  });
  const report = await transfer.run({ ...args, mode: "execute" });
  assert.equal(attempts, 1, "exactly one write attempt, no retry");
  assert.equal(calls.create.length, 1);
  assert.equal(report.items[0].status, "indeterminate");
  assert.equal(report.items[1].reason, "batch_stopped_after_indeterminate");
  assert.equal(JSON.stringify(report).includes("upstream detail"), false);
});

test("media without resolved bytes becomes pending_manual, never text-only", async () => {
  const { transfer, calls } = transferWith([limitErrorPost(), metricoolPost()]);
  const report = await transfer.run({ ...args, mode: "execute" });
  const ig = report.items.find(item => item.network === "instagram");
  assert.equal(ig.status, "pending_manual");
  assert.equal(ig.reason, "media_bytes_unavailable");
  assert.equal(calls.create.some(call => call.input.channelId === "ch-ig"), false);
});

test("media bytes go through the existing Buffer upload and are cached per source", async () => {
  const mp4 = Buffer.from([0, 0, 0, 20, 102, 116, 121, 112, 105, 115, 111, 109]);
  const { transfer, calls } = transferWith([limitErrorPost(), metricoolPost()], {}, {
    mediaResolver: async () => ({ bytes: mp4, filename: "reel.mp4" })
  });
  await transfer.run({ ...args, mode: "execute" });
  await transfer.run({ ...args, mode: "execute" });
  assert.equal(calls.upload.length, 1, "second run reuses the cached asset");
  assert.equal(calls.upload[0].kind, "video");
});

test("unsupported channel flows and ambiguous mapping are pending_manual", async () => {
  const tiktok = metricoolPost({
    providers: [{ network: "tiktok", status: "PENDING", detailedStatus: "Pending" }]
  });
  const { transfer, calls } = transferWith([limitErrorPost(), tiktok], {
    channels: [
      { id: "ch-tt", name: "black.red.ofc", displayName: "black.red.ofc", service: "tiktok",
        type: "profile", hasActiveMemberDevice: true, organizationId: "org-1" },
      { id: "ch-threads", name: "alvex.rise", displayName: "alvex.rise", service: "threads",
        type: "profile", hasActiveMemberDevice: true, organizationId: "org-1" }
    ]
  });
  const report = await transfer.run({ ...args, mode: "execute" });
  const item = report.items.find(entry => entry.network === "tiktok");
  assert.equal(item.status, "pending_manual");
  assert.equal(item.reason, "channel_flow_unsupported");
  assert.equal(calls.create.some(call => call.input.channelId === "ch-tt"), false);
});

test("input validation defaults to dry-run and requires confirmation to execute", () => {
  const base = { blog_id: "8261900", start: "2026-12-09", end: "2026-12-31", timezone: "America/Sao_Paulo" };
  assert.equal(validateTransferInput(base).value.mode, "dry-run");
  assert.equal(validateTransferInput({ ...base, mode: "execute" }).error, "confirmation_required");
  assert.equal(validateTransferInput({ ...base, mode: "execute", confirmed: true }).value.mode, "execute");
  assert.equal(validateTransferInput({ ...base, mode: "publish" }).error, "invalid_transfer_input");
  assert.equal(validateTransferInput({ ...base, unexpected: 1 }).error, "invalid_transfer_input");
  assert.equal(validateTransferInput({ ...base, channelMap: { instagram: { organizationId: "org-1", channelId: "ch-ig" } } }).value.channelMap.instagram.channelId, "ch-ig");
});

test("route is admin + write-protected, dry-run by default, execute needs confirmation", async () => {
  const routes = new Map();
  const app = { post: (path, ...handlers) => routes.set(path, handlers) };
  const { buffer, calls } = fakeBuffer();
  let metricoolCalls = 0;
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
    callTool: async () => { metricoolCalls++; return payload([limitErrorPost()]); },
    buffer,
    clock
  });
  // fetchScheduledPosts needs a client with listTools; stub via withMetricool
  // operation receiving a fake client instead.
  const handlers = routes.get("/api/transfer/metricool-buffer");
  assert.equal(handlers.length, 3);
  const handler = handlers[2];
  const response = () => ({
    statusCode: 200, set() { return this; },
    status(value) { this.statusCode = value; return this; },
    json(value) { this.body = value; return this; }
  });
  const base = { blog_id: "8261900", start: "2026-12-09", end: "2026-12-31", timezone: "America/Sao_Paulo" };

  const denied = response();
  await handler({ body: { ...base, mode: "execute" } }, denied);
  assert.equal(denied.statusCode, 400);
  assert.deepEqual(denied.body, { error: "confirmation_required" });
  assert.equal(calls.create.length, 0);
  assert.equal(metricoolCalls, 0, "unconfirmed execute must not even read Metricool");

  const dryRun = response();
  await handler({ body: base }, dryRun);
  assert.equal(dryRun.body.mode, "dry-run");
  assert.equal(dryRun.body.summary.would_transfer, 1);
  assert.equal(calls.create.length, 0, "dry-run route must not write to Buffer");

  const executed = response();
  await handler({ body: { ...base, mode: "execute", confirmed: true } }, executed);
  assert.equal(executed.body.summary.transferred, 1);
  assert.equal(calls.create.length, 1);
});

test("copy deleted from Buffer queue is recreated on re-run; dry-run reflects it", async () => {
  const { transfer, calls, queue } = transferWith([limitErrorPost(), metricoolPost()], {}, {
    mediaResolver: async () => ({ asset: { id: "asset-1", kind: "video" } })
  });
  const first = await transfer.run({ ...args, mode: "execute" });
  assert.equal(first.summary.transferred, 2);
  assert.equal(queue.length, 2);

  // Operator deletes the queued copies (e.g. to recreate in automatic mode
  // after reconnecting the channel). Dry-run must show them transferable
  // again, not suppressed by the deterministic intent.
  queue.length = 0;
  const dryRun = await transfer.run({ ...args });
  assert.equal(dryRun.summary.would_transfer, 2);

  const second = await transfer.run({ ...args, mode: "execute" });
  assert.equal(second.summary.transferred, 2, "deleted copies are recreated");
  assert.equal(queue.length, 2);
  assert.notDeepEqual(
    second.items.map(item => item.bufferPostId).sort(),
    first.items.map(item => item.bufferPostId).sort(),
    "recreated posts are new Buffer posts"
  );
  assert.equal(calls.create.length, 4);
});

test("queue verification failure fails closed and creates nothing", async () => {
  const { transfer, calls } = transferWith([limitErrorPost(), metricoolPost()], {
    queueImpl: async () => { throw new Error("transient upstream detail"); }
  }, {
    mediaResolver: async () => ({ asset: { id: "asset-1", kind: "video" } })
  });
  const dryRun = await transfer.run({ ...args });
  assert.equal(dryRun.summary.pending_manual, 2);
  assert.ok(dryRun.items.every(item => item.reason === "buffer_queue_unavailable"));
  const executed = await transfer.run({ ...args, mode: "execute" });
  assert.equal(executed.summary.pending_manual, 2);
  assert.equal(calls.create.length, 0, "unverifiable queue must never create");
  assert.equal(JSON.stringify(executed).includes("transient upstream detail"), false);
});
