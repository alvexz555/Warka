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
const createTestManager = options => createApprovalBinding({ verifyMediaIntegrity: mediaOk, ...options });

async function prepared(manager, binding = base()) {
  const issued = await manager.issue({ binding, actorId: "admin-user" });
  await manager.authorize({ approvalId: issued.approvalId, actorId: "admin-user", proof: `webauthn:${issued.bindingHash}` });
  return issued;
}

test("payload alterations to text, channel, schedule, or provider are rejected before dispatch", async () => {
  for (const mutate of [p => p.text += " alterado", p => p.channelId = "other", p => p.scheduledAt = "2027-01-01T13:00:00.000Z", p => p.provider = "metricool"]) {
    const manager = createTestManager({ verifyHumanProof: proofOk });
    const issued = await prepared(manager);
    const changed = base(); mutate(changed);
    let calls = 0;
    await assert.rejects(manager.consume({ approvalId: issued.approvalId, actorId: "admin-user", binding: changed, idempotencyKey: key, dispatch: async () => { calls++; } }), { code: "payload_changed" });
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
  const manager = createApprovalBinding({
    verifyHumanProof: proofOk,
    verifyMediaIntegrity: async () => ({ bytes: ++reads === 1 ? mediaBytes : Buffer.from([255,216,255,11]), filename: "upload.jpg", organizationId: "org-a" })
  });
  const issued = await prepared(manager);
  let calls = 0;
  await assert.rejects(manager.consume({ approvalId: issued.approvalId, actorId: "admin-user", binding: base(), idempotencyKey: key, dispatch: async () => { calls++; } }), { code: "media_integrity_mismatch" });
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
  const manager = createTestManager({ clock: () => now, ttlMs: 10, verifyHumanProof: proofOk });
  const expired = await manager.issue({ binding: base(), actorId: "admin-user" });
  now += 11;
  let calls = 0;
  await assert.rejects(manager.authorize({ approvalId: expired.approvalId, actorId: "admin-user", proof: `webauthn:${expired.bindingHash}` }), { code: "challenge_expired" });
  assert.equal(calls, 0);

  now = 2_000;
  const revoked = await manager.issue({ binding: base(), actorId: "admin-user" });
  assert.equal(manager.revoke({ approvalId: revoked.approvalId, actorId: "admin-user" }), true);
  await assert.rejects(manager.authorize({ approvalId: revoked.approvalId, actorId: "admin-user", proof: `webauthn:${revoked.bindingHash}` }), { code: "challenge_unavailable" });

  const approved = await prepared(manager);
  const result = await manager.consume({ approvalId: approved.approvalId, actorId: "admin-user", binding: base(), idempotencyKey: key, dispatch: async () => { calls++; return { postId: "mock-1" }; } });
  assert.deepEqual(result, { postId: "mock-1" });
  assert.deepEqual(await manager.consume({ approvalId: approved.approvalId, actorId: "admin-user", binding: base(), idempotencyKey: key, dispatch: async () => { calls++; } }), result);
  await assert.rejects(manager.consume({ approvalId: approved.approvalId, actorId: "admin-user", binding: base(), idempotencyKey: key + "-different", dispatch: async () => { calls++; } }), { code: "replay_conflict" });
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
  const manager = createTestManager({ verifyHumanProof: proofOk });
  const issued = await prepared(manager);
  let release;
  let calls = 0;
  const dispatch = () => { calls++; return new Promise(resolve => { release = resolve; }); };
  const first = manager.consume({ approvalId: issued.approvalId, actorId: "admin-user", binding: base(), idempotencyKey: key, dispatch });
  await new Promise(resolve => setImmediate(resolve));
  await assert.rejects(manager.consume({ approvalId: issued.approvalId, actorId: "admin-user", binding: base(), idempotencyKey: key, dispatch }), { code: "approval_in_flight" });
  assert.equal(calls, 1);
  release({ ok: true });
  assert.deepEqual(await first, { ok: true });

  const uncertain = await prepared(manager);
  await assert.rejects(manager.consume({ approvalId: uncertain.approvalId, actorId: "admin-user", binding: base(), idempotencyKey: key + "-2", dispatch: async () => { throw new Error("unknown provider outcome"); } }), /unknown provider outcome/);
  await assert.rejects(manager.consume({ approvalId: uncertain.approvalId, actorId: "admin-user", binding: base(), idempotencyKey: key + "-2", dispatch: async () => { calls++; } }), { code: "approval_not_ready" });
  assert.equal(calls, 1);
});


test("approval expiring during asynchronous media check never dispatches", async () => {
  let now = 1000;
  let reads = 0;
  let calls = 0;
  const manager = createApprovalBinding({
    clock: () => now, ttlMs: 10, verifyHumanProof: proofOk,
    verifyMediaIntegrity: async () => {
      if (++reads === 2) now = 1010;
      return { bytes: mediaBytes, filename: "upload.jpg", organizationId: "org-a" };
    }
  });
  const issued = await prepared(manager);
  await assert.rejects(manager.consume({ approvalId: issued.approvalId, actorId: "admin-user", binding: base(), idempotencyKey: key, dispatch: async () => { calls++; } }), { code: "challenge_expired" });
  assert.equal(calls, 0);
});
