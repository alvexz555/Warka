import test from "node:test";
import assert from "node:assert/strict";
import { createApprovalBinding, inspectMediaBytes, createMediaIntegritySnapshot } from "../server/approval-binding.js";

const mediaBytes = Buffer.from([255,216,255,10]);
const mediaSha = inspectMediaBytes({ filename: "upload.jpg", kind: "image", bytes: mediaBytes }).sha256;
const base = () => ({ provider: "buffer", accountId: "org-a", channelId: "channel-a", text: "Texto aprovado", mode: "customScheduled", scheduledAt: "2027-01-01T12:00:00.000Z", schedulingType: "automatic", media: { id: "asset-1", kind: "image", sha256: mediaSha } });
const key = "approval-idempotency-key-0001";
// Test seam only: this deterministic stub is not WebAuthn and proves nothing
// about a human. Production must inject a real credential-backed verifier.
const proofOk = async ({ proof, bindingHash }) => proof === `webauthn:${bindingHash}`;
const mediaOk = async () => ({ bytes: mediaBytes, filename: "upload.jpg", organizationId: "org-a" });
const createTestManager = options => {
  const { dispatchers = {}, ...settings } = options ?? {};
  return createApprovalBinding({
    verifyMediaIntegrity: mediaOk,
    dispatchers: { buffer: async () => ({ postId: "mock-1" }), ...dispatchers },
    ...settings
  });
};

async function prepared(manager, binding = base()) {
  const issued = await manager.issue({ binding, actorId: "admin-user" });
  await manager.authorize({ approvalId: issued.approvalId, actorId: "admin-user", proof: `webauthn:${issued.bindingHash}` });
  return issued;
}

test("payload alterations to text, channel, schedule, or provider are rejected before dispatch", async () => {
  for (const mutate of [p => p.text += " alterado", p => p.channelId = "other", p => p.scheduledAt = "2027-01-01T13:00:00.000Z", p => p.provider = "metricool"]) {
    let calls = 0;
    const manager = createTestManager({
      verifyHumanProof: proofOk,
      dispatchers: { buffer: async () => { calls++; }, metricool: async () => { calls++; } }
    });
    const issued = await prepared(manager);
    const changed = base(); mutate(changed);
    await assert.rejects(manager.consume({ approvalId: issued.approvalId, actorId: "admin-user", binding: changed, idempotencyKey: key }), { code: "payload_changed" });
    assert.equal(calls, 0);
  }
});

test("media evidence must be actual bytes; invented callbacks, substitutions, and empty files fail closed", async () => {
  const invented = createApprovalBinding({ verifyMediaIntegrity: async () => true });
  await assert.rejects(invented.issue({ binding: base(), actorId: "admin-user" }), { code: "media_integrity_unavailable" });
  assert.throws(() => inspectMediaBytes({ filename: "upload.jpg", kind: "image", bytes: Buffer.alloc(0) }), TypeError);
  const snapshot = createMediaIntegritySnapshot({ binding: base(), asset: base().media, filename: "upload.jpg", organizationId: "org-a", bytes: mediaBytes });
  assert.match(snapshot.snapshotHash, /^[a-f0-9]{64}$/);
  assert.throws(() => createMediaIntegritySnapshot({ binding: base(), asset: base().media, filename: "upload.jpg", organizationId: "other-org", bytes: mediaBytes }), TypeError);
  assert.throws(() => createMediaIntegritySnapshot({ binding: base(), asset: base().media, filename: "upload.jpg", organizationId: "org-a", bytes: Buffer.from([255,216,255,11]) }), TypeError);
});

test("media replacement after approval is rejected before dispatch", async () => {
  let reads = 0;
  let calls = 0;
  const manager = createApprovalBinding({
    verifyHumanProof: proofOk,
    dispatchers: { buffer: async () => { calls++; } },
    verifyMediaIntegrity: async () => ({ bytes: ++reads === 1 ? mediaBytes : Buffer.from([255,216,255,11]), filename: "upload.jpg", organizationId: "org-a" })
  });
  const issued = await prepared(manager);
  await assert.rejects(manager.consume({ approvalId: issued.approvalId, actorId: "admin-user", binding: base(), idempotencyKey: key }), { code: "media_integrity_mismatch" });
  assert.equal(calls, 0);
});

test("proof cannot be substituted or used by another actor; no verifier fails closed", async () => {
  const manager = createTestManager({ verifyHumanProof: proofOk });
  const issued = await manager.issue({ binding: base(), actorId: "admin-user" });
  await assert.rejects(manager.authorize({ approvalId: issued.approvalId, actorId: "other", proof: `webauthn:${issued.bindingHash}` }), { code: "actor_mismatch" });
  await assert.rejects(manager.authorize({ approvalId: issued.approvalId, actorId: "admin-user", proof: "shared-token-is-not-proof" }), { code: "human_proof_invalid" });
  const missingMediaVerifier = createApprovalBinding({ verifyHumanProof: proofOk });
  await assert.rejects(missingMediaVerifier.issue({ binding: base(), actorId: "admin-user" }), { code: "media_integrity_unavailable", status: 503 });

  const noVerifier = createApprovalBinding();
  const unverified = await noVerifier.issue({ binding: { ...base(), media: null }, actorId: "admin-user" });
  await assert.rejects(noVerifier.authorize({ approvalId: unverified.approvalId, actorId: "admin-user", proof: true }), { code: "human_proof_unavailable", status: 503 });
});

test("expiry, revocation, replay and idempotency never dispatch twice", async () => {
  let now = 1_000;
  let calls = 0;
  const manager = createTestManager({
    clock: () => now, ttlMs: 10, verifyHumanProof: proofOk,
    dispatchers: { buffer: async () => { calls++; return { postId: "mock-1" }; } }
  });
  const expired = await manager.issue({ binding: base(), actorId: "admin-user" });
  now += 11;
  await assert.rejects(manager.authorize({ approvalId: expired.approvalId, actorId: "admin-user", proof: `webauthn:${expired.bindingHash}` }), { code: "challenge_expired" });
  assert.equal(calls, 0);

  now = 2_000;
  const revoked = await manager.issue({ binding: base(), actorId: "admin-user" });
  assert.equal(manager.revoke({ approvalId: revoked.approvalId, actorId: "admin-user" }), true);
  await assert.rejects(manager.authorize({ approvalId: revoked.approvalId, actorId: "admin-user", proof: `webauthn:${revoked.bindingHash}` }), { code: "challenge_unavailable" });

  const approved = await prepared(manager);
  const result = await manager.consume({ approvalId: approved.approvalId, actorId: "admin-user", binding: base(), idempotencyKey: key });
  assert.deepEqual(result, { postId: "mock-1" });
  assert.deepEqual(await manager.consume({ approvalId: approved.approvalId, actorId: "admin-user", binding: base(), idempotencyKey: key }), result);
  await assert.rejects(manager.consume({ approvalId: approved.approvalId, actorId: "admin-user", binding: base(), idempotencyKey: key + "-different" }), { code: "replay_conflict" });
  assert.equal(calls, 1);
});

test("approval records are capped and expired records are reclaimed before refusing new work", async () => {
  let now = 1_000;
  const manager = createApprovalBinding({ clock: () => now, ttlMs: 10, maxRecords: 1 });
  const first = await manager.issue({ binding: { ...base(), media: null }, actorId: "admin-user" });
  await assert.rejects(
    manager.issue({ binding: { ...base(), media: null }, actorId: "admin-user" }),
    { code: "approval_capacity", status: 503 }
  );
  now += 10;
  const second = await manager.issue({ binding: { ...base(), media: null }, actorId: "admin-user" });
  await assert.rejects(
    manager.authorize({ approvalId: first.approvalId, actorId: "admin-user", proof: true }),
    { code: "challenge_unavailable" }
  );
  assert.notEqual(first.approvalId, second.approvalId);
});

test("concurrent consume admits only one dispatch and marks uncertain outcome terminal", async () => {
  let release;
  let calls = 0;
  const dispatch = () => {
    calls++;
    if (calls === 1) return new Promise(resolve => { release = resolve; });
    throw new Error("unknown provider outcome");
  };
  const manager = createTestManager({ verifyHumanProof: proofOk, dispatchers: { buffer: dispatch } });
  const issued = await prepared(manager);
  const request = { approvalId: issued.approvalId, actorId: "admin-user", binding: base(), idempotencyKey: key };
  const first = manager.consume(request);
  await new Promise(resolve => setImmediate(resolve));
  await assert.rejects(manager.consume(request), { code: "approval_in_flight" });
  assert.equal(calls, 1);
  release({ ok: true });
  assert.deepEqual(await first, { ok: true });

  const uncertain = await prepared(manager);
  const uncertainRequest = { approvalId: uncertain.approvalId, actorId: "admin-user", binding: base(), idempotencyKey: key + "-2" };
  await assert.rejects(manager.consume(uncertainRequest), /unknown provider outcome/);
  await assert.rejects(manager.consume(uncertainRequest), { code: "approval_not_ready" });
  assert.equal(calls, 2);
});


test("approval expiring during asynchronous media check never dispatches", async () => {
  let now = 1000;
  let reads = 0;
  let calls = 0;
  const manager = createApprovalBinding({
    clock: () => now, ttlMs: 10, verifyHumanProof: proofOk,
    dispatchers: { buffer: async () => { calls++; } },
    verifyMediaIntegrity: async () => {
      if (++reads === 2) now = 1010;
      return { bytes: mediaBytes, filename: "upload.jpg", organizationId: "org-a" };
    }
  });
  const issued = await prepared(manager);
  await assert.rejects(manager.consume({ approvalId: issued.approvalId, actorId: "admin-user", binding: base(), idempotencyKey: key }), { code: "challenge_expired" });
  assert.equal(calls, 0);
});

test("approved Buffer dispatch is server-bound; request callbacks and provider tampering cannot reroute", async () => {
  let bufferCalls = 0;
  let metricoolCalls = 0;
  let injectedCalls = 0;
  const configured = {
    buffer: async binding => { bufferCalls++; assert.equal(binding.provider, "buffer"); return { provider: "buffer" }; },
    metricool: async () => { metricoolCalls++; return { provider: "metricool" }; }
  };
  const manager = createTestManager({ verifyHumanProof: proofOk, dispatchers: configured });
  // Mutating the original server config after construction cannot replace authority.
  configured.buffer = async () => { metricoolCalls++; return { provider: "metricool" }; };
  const issued = await prepared(manager);

  await assert.rejects(manager.consume({
    approvalId: issued.approvalId, actorId: "admin-user", binding: base(), idempotencyKey: key,
    dispatch: async () => { injectedCalls++; }
  }), { code: "invalid_payload" });
  const altered = base();
  altered.provider = "metricool";
  await assert.rejects(manager.consume({ approvalId: issued.approvalId, actorId: "admin-user", binding: altered, idempotencyKey: key }), { code: "payload_changed" });
  assert.deepEqual({ bufferCalls, metricoolCalls, injectedCalls }, { bufferCalls: 0, metricoolCalls: 0, injectedCalls: 0 });

  assert.deepEqual(await manager.consume({ approvalId: issued.approvalId, actorId: "admin-user", binding: base(), idempotencyKey: key }), { provider: "buffer" });
  assert.deepEqual({ bufferCalls, metricoolCalls, injectedCalls }, { bufferCalls: 1, metricoolCalls: 0, injectedCalls: 0 });
});

test("missing trusted provider dispatcher fails closed", async () => {
  const manager = createApprovalBinding({ verifyHumanProof: proofOk });
  const approved = await prepared(manager, { ...base(), media: null });
  await assert.rejects(manager.consume({
    approvalId: approved.approvalId, actorId: "admin-user", binding: { ...base(), media: null }, idempotencyKey: key
  }), { code: "dispatch_unavailable", status: 503 });
});
