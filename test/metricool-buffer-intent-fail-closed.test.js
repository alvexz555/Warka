import test from 'node:test';
import assert from 'node:assert/strict';
import { createMetricoolBufferIntentService } from '../server/metricool-buffer-intent.js';
import { expectCode, fileStores, intentId, payload, rmSync, service, sourceId } from './metricool-buffer-intent-helpers.js';

const NO_VERIFIER_CODE = 'provider_verification_unavailable';

test('unconfigured service rejects free-string Metricool facts and positive reconciliation; timeout never opens fallback', async () => {
  const f = fileStores();
  try {
    const svc = createMetricoolBufferIntentService({ store: f.a });
    await svc.create({ intentId, sourceId, bufferPayload: payload });

    await assert.rejects(svc.recordMetricoolOutcome({ intentId, outcome: 'published' }), expectCode(NO_VERIFIER_CODE));
    await assert.rejects(svc.recordMetricoolOutcome({ intentId, outcome: 'rejected_before_send', evidenceRef: 'invented-ref' }), expectCode(NO_VERIFIER_CODE));
    assert.equal((await svc.get(intentId)).state, 'metricool_pending');

    await svc.recordMetricoolOutcome({ intentId, outcome: 'timeout' });
    const challenge = await svc.getReconciliationChallenge(intentId, 'metricool_published');
    await assert.rejects(svc.reconcile({
      intentId, resolution: 'metricool_published', typedConfirmation: challenge, evidenceRef: 'screenshot-string'
    }), expectCode(NO_VERIFIER_CODE));
    assert.equal((await svc.get(intentId)).state, 'reconciliation_required');
    await assert.rejects(svc.getFallbackConsentChallenge(intentId), expectCode('fallback_not_eligible'));
    await assert.rejects(svc.authorizeFallback({ intentId, typedConfirmation: 'PUBLICAR NO BUFFER' }), expectCode('fallback_not_eligible'));
  } finally { rmSync(f.directory, { recursive: true, force: true }); }
});

test('unconfigured service rejects arbitrary Buffer acceptance/rejection and reconciling strings', async () => {
  const f = fileStores();
  try {
    const setup = service(f.a);
    await setup.create({ intentId, sourceId, bufferPayload: payload });
    await setup.recordMetricoolOutcome({ intentId, outcome: 'rejected_before_send', evidenceRef: 'test-ref' });
    await setup.authorizeFallback({ intentId, typedConfirmation: await setup.getFallbackConsentChallenge(intentId) });
    await setup.claimFallback({ intentId, attemptId: 'attempt-0001' });

    const svc = createMetricoolBufferIntentService({ store: f.b });
    await assert.rejects(svc.recordBufferOutcome({ intentId, attemptId: 'attempt-0001', outcome: 'accepted', providerPostId: 'fake-buffer-id' }), expectCode(NO_VERIFIER_CODE));
    await assert.rejects(svc.recordBufferOutcome({ intentId, attemptId: 'attempt-0001', outcome: 'rejected_before_send', evidenceRef: 'fake-buffer-rejection' }), expectCode(NO_VERIFIER_CODE));
    assert.equal((await svc.get(intentId)).state, 'buffer_submission_claimed');

    await svc.recordBufferOutcome({ intentId, attemptId: 'attempt-0001', outcome: 'timeout' });
    const challenge = await svc.getReconciliationChallenge(intentId, 'buffer_accepted');
    await assert.rejects(svc.reconcile({
      intentId, resolution: 'buffer_accepted', typedConfirmation: challenge, evidenceRef: 'free-form-is-not-proof'
    }), expectCode(NO_VERIFIER_CODE));
    assert.equal((await svc.get(intentId)).state, 'reconciliation_required');
    await assert.rejects(svc.claimFallback({ intentId, attemptId: 'attempt-0002' }), expectCode('fallback_not_authorized'));
  } finally { rmSync(f.directory, { recursive: true, force: true }); }
});

test('legacy rejected history remains readable but cannot grant fallback consent without fresh verification', async () => {
  const f = fileStores();
  try {
    const legacyWriter = service(f.a);
    await legacyWriter.create({ intentId, sourceId, bufferPayload: payload });
    await legacyWriter.recordMetricoolOutcome({ intentId, outcome: 'rejected_before_send', evidenceRef: 'old-unverified-ref' });

    const current = createMetricoolBufferIntentService({ store: f.b });
    const legacy = await current.get(intentId);
    assert.equal(legacy.state, 'metricool_rejected_before_send');
    assert.equal(legacy.history.at(-1).evidenceRef, 'old-unverified-ref');
    await assert.rejects(current.getFallbackConsentChallenge(intentId), expectCode(NO_VERIFIER_CODE));
    await assert.rejects(current.authorizeFallback({ intentId, typedConfirmation: `PUBLICAR NO BUFFER ${intentId} ${legacy.payloadHash.slice(0, 12)}` }), expectCode(NO_VERIFIER_CODE));
    assert.equal((await current.get(intentId)).state, 'metricool_rejected_before_send');
  } finally { rmSync(f.directory, { recursive: true, force: true }); }
});

test('an installed verifier must affirm independently and is not handed caller evidence strings', async () => {
  const f = fileStores();
  const verifierCalls = [];
  try {
    const svc = createMetricoolBufferIntentService({
      store: f.a,
      verifyProviderOutcome: async input => { verifierCalls.push(input); return false; }
    });
    await svc.create({ intentId, sourceId, bufferPayload: payload });
    await assert.rejects(svc.recordMetricoolOutcome({ intentId, outcome: 'rejected_before_send', evidenceRef: 'request-controlled-ref' }), expectCode('provider_verification_failed'));
    assert.equal((await svc.get(intentId)).state, 'metricool_pending');
    assert.equal(verifierCalls.length, 1);
    assert.equal(Object.hasOwn(verifierCalls[0], 'evidenceRef'), false);
    assert.equal(verifierCalls[0].resolution, 'metricool_rejected_before_send');
  } finally { rmSync(f.directory, { recursive: true, force: true }); }
});

test('legacy terminal provider claims remain readable and cannot reopen dispatch paths', async () => {
  const f = fileStores();
  try {
    const oldWriter = service(f.a);
    const secondId = 'metricool-intent-0002';
    await oldWriter.create({ intentId: secondId, sourceId: 'metricool-post-0002', bufferPayload: payload });
    await oldWriter.recordMetricoolOutcome({ intentId: secondId, outcome: 'rejected_before_send', evidenceRef: 'historical-ref' });
    await oldWriter.authorizeFallback({ intentId: secondId, typedConfirmation: await oldWriter.getFallbackConsentChallenge(secondId) });
    await oldWriter.claimFallback({ intentId: secondId, attemptId: 'attempt-0002' });
    await oldWriter.recordBufferOutcome({ intentId: secondId, attemptId: 'attempt-0002', outcome: 'accepted', providerPostId: 'historical-post-id' });

    const current = createMetricoolBufferIntentService({ store: f.b });
    const oldTerminal = await current.get(secondId);
    assert.equal(oldTerminal.state, 'buffer_accepted');
    assert.equal(oldTerminal.bufferPostId, 'historical-post-id');
    assert.equal(oldTerminal.history.at(-1).type, 'buffer_accepted');
    await assert.rejects(current.getFallbackConsentChallenge(secondId), expectCode('fallback_not_eligible'));
    await assert.rejects(current.claimFallback({ intentId: secondId, attemptId: 'attempt-0003' }), expectCode('fallback_not_authorized'));
  } finally { rmSync(f.directory, { recursive: true, force: true }); }
});
