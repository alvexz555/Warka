import test from 'node:test';
import assert from 'node:assert/strict';
import { assessReadOnlyReconciliation } from '../server/metricool-buffer-intent-readonly-reconciliation.js';
import { expectCode, fileStores, intentId, payload, rmSync, service, sourceId } from './metricool-buffer-intent-helpers.js';

function row(overrides = {}) {
  return {
    providerPostId: 'provider-post-0001', attemptId: 'attempt-buffer-0001',
    organizationId: payload.organizationId, channelId: payload.channelId,
    status: 'scheduled', payloadHash: 'a'.repeat(64), ...overrides
  };
}
function response({ provider = 'buffer', pages, ...overrides } = {}) {
  return { ok: true, provider, complete: true, truncated: false,
    pages: pages || [{ items: [], hasNextPage: false, endCursor: null }], ...overrides };
}
const attemptId = 'attempt-buffer-0001';
const intent = { payloadHash: 'a'.repeat(64), bufferPayload: payload, pause: { attemptId } };

test('timeout, query errors, and crash recovery stay unresolved and never authorize fallback', async () => {
  const f = fileStores();
  try {
    const svc = service(f.a);
    await svc.create({ intentId, sourceId, bufferPayload: payload });
    await svc.recordMetricoolOutcome({ intentId, outcome: 'timeout' });
    const observed = await svc.inspectReadOnlyReconciliation({ intentId, attemptId: 'metricool-attempt-local', response: { ok: false, provider: 'metricool', error: 'timeout' } });
    assert.equal(observed.status, 'attempt_identity_unavailable');
    assert.equal(observed.noPublicationVerified, false);
    assert.equal(observed.canPermitFallback, false);
    await assert.rejects(svc.getFallbackConsentChallenge(intentId), expectCode('fallback_not_eligible'));
    await assert.rejects(svc.reconcile({ intentId, resolution: 'no_publication_verified', typedConfirmation: 'whatever', evidenceRef: 'free-text-screenshot' }), expectCode('invalid_reconciliation'));
    assert.equal((await svc.get(intentId)).state, 'reconciliation_required');
  } finally { rmSync(f.directory, { recursive: true, force: true }); }
});

test('Buffer attempt identity is bound to the persisted paused attempt', async () => {
  const f = fileStores();
  try {
    const svc = service(f.a);
    await svc.create({ intentId, sourceId, bufferPayload: payload });
    await svc.recordMetricoolOutcome({ intentId, outcome: 'rejected_before_send', evidenceRef: 'upstream-ref' });
    await svc.authorizeFallback({ intentId, typedConfirmation: await svc.getFallbackConsentChallenge(intentId) });
    await svc.claimFallback({ intentId, attemptId });
    await svc.recordBufferOutcome({ intentId, attemptId, outcome: 'network_error' });
    const wrongAttempt = await svc.inspectReadOnlyReconciliation({ intentId, attemptId: 'other-attempt-0001', response: response() });
    assert.equal(wrongAttempt.status, 'attempt_identity_unavailable');
    const failedRead = await svc.inspectReadOnlyReconciliation({ intentId, attemptId, response: { ok: false, provider: 'buffer', error: 'timeout' } });
    assert.equal(failedRead.status, 'query_failed');
    const inspected = await svc.inspectReadOnlyReconciliation({ intentId, attemptId, response: response() });
    assert.equal(inspected.status, 'absence_unproven');
    assert.equal(inspected.canPermitFallback, false);
  } finally { rmSync(f.directory, { recursive: true, force: true }); }
});

test('partial, truncated, empty, malformed and looping pagination fail closed', () => {
  const cases = [
    response({ complete: false }),
    response({ truncated: true }),
    response({ pages: [] }),
    response({ pages: [{ items: [], hasNextPage: true, endCursor: 'cursor-1' }] }),
    response({ pages: [
      { items: [], hasNextPage: true, endCursor: 'cursor-1' },
      { items: [], hasNextPage: true, endCursor: 'cursor-1' }
    ] }),
    response({ pages: [{ items: [{ id: 'only-an-id' }], hasNextPage: false, endCursor: null }] })
  ];
  for (const input of cases) {
    const result = assessReadOnlyReconciliation({ provider: 'buffer', intent, attemptId, response: input });
    assert.notEqual(result.status, 'absence_unproven');
    assert.equal(result.noPublicationVerified, false);
    assert.equal(result.canPermitFallback, false);
  }
});

test('verified-looking rejection and unknown statuses do not prove a safe retry', () => {
  const rejection = assessReadOnlyReconciliation({ provider: 'buffer', intent, attemptId,
    response: response({ pages: [{ items: [row({ status: 'rejected_before_send' })], hasNextPage: false, endCursor: null }] }) });
  assert.equal(rejection.status, 'status_unverified');
  assert.equal(rejection.canPermitFallback, false);

  const ambiguous = assessReadOnlyReconciliation({ provider: 'buffer', intent, attemptId,
    response: response({ pages: [{ items: [row({ status: 'unknown_pending' })], hasNextPage: false, endCursor: null }] }) });
  assert.equal(ambiguous.status, 'status_unverified');
  assert.equal(ambiguous.noPublicationVerified, false);
});

test('exact attempt/channel activity blocks fallback, while text or wrong-channel matches are only false positives', () => {
  const exact = assessReadOnlyReconciliation({ provider: 'buffer', intent, attemptId,
    response: response({ pages: [{ items: [row()], hasNextPage: false, endCursor: null }] }) });
  assert.equal(exact.status, 'provider_activity_found');
  assert.equal(exact.canPermitFallback, false);

  const falsePositive = assessReadOnlyReconciliation({ provider: 'buffer', intent, attemptId,
    response: response({ pages: [{ items: [row({ attemptId: 'another-attempt-0001', channelId: 'other-channel', payloadHash: 'b'.repeat(64) })], hasNextPage: false, endCursor: null }] }) });
  assert.equal(falsePositive.status, 'absence_unproven');
  assert.equal(falsePositive.noPublicationVerified, false);

  const duplicateCorrelation = assessReadOnlyReconciliation({ provider: 'buffer', intent, attemptId,
    response: response({ pages: [{ items: [row(), row({ providerPostId: 'provider-post-0002' })], hasNextPage: false, endCursor: null }] }) });
  assert.equal(duplicateCorrelation.status, 'ambiguous');
});

test('current scheduled-post API shape lacks attempt/channel/status proof and cannot be treated as absence', () => {
  const actualBufferShape = response({ pages: [{ items: [{ id: 'post-1', text: payload.text, dueAt: '2026-12-11T10:00:00Z', channel: { name: 'Instagram', service: 'instagram' } }], hasNextPage: false, endCursor: null }] });
  assert.equal(assessReadOnlyReconciliation({ provider: 'buffer', intent, attemptId, response: actualBufferShape }).status, 'incomplete');
  const mismatchedProvider = assessReadOnlyReconciliation({ provider: 'metricool', intent, attemptId, response: actualBufferShape });
  assert.equal(mismatchedProvider.status, 'query_failed');
});
