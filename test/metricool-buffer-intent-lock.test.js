import test from 'node:test';
import assert from 'node:assert/strict';
import { createMetricoolBufferIntentService } from '../server/metricool-buffer-intent.js';
import { expectCode, fileStores, intentId, payload, rmSync, sourceId } from './metricool-buffer-intent-helpers.js';

test('provider checks run outside the store lock; nested update invalidates that verification safely', async () => {
  const f = fileStores();
  try {
    const store = f.a;
    let calls = 0;
    let refreshed = false;
    const svc = createMetricoolBufferIntentService({
      store,
      verifyProviderOutcome: async () => {
        calls += 1;
        // A nested update would deadlock if verification held the store lock.
        // It also advances the shared generation, so the first proof is stale.
        if (!refreshed) {
          refreshed = true;
          await store.update(state => { state.tokens = { access_token: 'refreshed-during-verification' }; });
        }
        return true;
      }
    });
    await svc.create({ intentId, sourceId, bufferPayload: payload });
    await assert.rejects(
      svc.recordMetricoolOutcome({ intentId, outcome: 'rejected_before_send', evidenceRef: 'verified-metricool-rejection' }),
      expectCode('concurrent_state_change')
    );
    assert.equal((await svc.get(intentId)).state, 'metricool_pending');
    // A fresh verification without concurrent writes can proceed through the path.
    await svc.recordMetricoolOutcome({ intentId, outcome: 'rejected_before_send', evidenceRef: 'verified-metricool-rejection' });
    const consent = await svc.getFallbackConsentChallenge(intentId);
    await svc.authorizeFallback({ intentId, typedConfirmation: consent });
    await svc.claimFallback({ intentId, attemptId: 'attempt-lock-0001' });
    await svc.recordBufferOutcome({ intentId, attemptId: 'attempt-lock-0001', outcome: 'rejected_before_send', evidenceRef: 'verified-buffer-rejection' });
    const reconcilePhrase = await svc.getReconciliationChallenge(intentId, 'buffer_accepted');
    await svc.reconcile({ intentId, resolution: 'buffer_accepted', typedConfirmation: reconcilePhrase, evidenceRef: 'human-check-1' });

    assert.ok(calls >= 6);
    assert.equal((await svc.get(intentId)).state, 'buffer_accepted');
    assert.deepEqual((await f.a.read()).tokens, { access_token: 'refreshed-during-verification' });
  } finally { rmSync(f.directory, { recursive: true, force: true }); }
});

test('a concurrent intent mutation during external verification rejects the stale result', async () => {
  const f = fileStores();
  try {
    const writer = createMetricoolBufferIntentService({ store: f.b });
    let verificationStarted;
    const started = new Promise(resolve => { verificationStarted = resolve; });
    let releaseVerification;
    const verificationGate = new Promise(resolve => { releaseVerification = resolve; });
    const svc = createMetricoolBufferIntentService({
      store: f.a,
      verifyProviderOutcome: async () => {
        verificationStarted();
        // This valid write runs while external verification is outside the lock.
        await writer.recordMetricoolOutcome({ intentId, outcome: 'timeout' });
        await verificationGate;
        return true;
      }
    });
    await svc.create({ intentId, sourceId, bufferPayload: payload });
    const pending = svc.recordMetricoolOutcome({ intentId, outcome: 'published' });
    await started;
    releaseVerification();
    await assert.rejects(pending, expectCode('concurrent_state_change'));
    const current = await svc.get(intentId);
    assert.equal(current.state, 'reconciliation_required');
    assert.equal(current.history.filter(event => event.type === 'metricool_published').length, 0);
    assert.equal(current.history.filter(event => event.type === 'metricool_ambiguous').length, 1);
  } finally { rmSync(f.directory, { recursive: true, force: true }); }
});

test('two verified results racing from one snapshot commit at most one transition', async () => {
  const f = fileStores();
  try {
    let calls = 0;
    let bothStarted;
    const started = new Promise(resolve => { bothStarted = resolve; });
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const verifyProviderOutcome = async () => {
      calls += 1;
      if (calls === 2) bothStarted();
      await gate;
      return true;
    };
    const a = createMetricoolBufferIntentService({ store: f.a, verifyProviderOutcome });
    const b = createMetricoolBufferIntentService({ store: f.b, verifyProviderOutcome });
    await a.create({ intentId, sourceId, bufferPayload: payload });
    const first = a.recordMetricoolOutcome({ intentId, outcome: 'published' });
    const second = b.recordMetricoolOutcome({ intentId, outcome: 'rejected_before_send', evidenceRef: 'verified-rejection' });
    await bothStarted;
    release();
    const results = await Promise.allSettled([first, second]);
    assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
    const rejected = results.find(result => result.status === 'rejected');
    assert.equal(rejected.reason.code, 'concurrent_state_change');
    const current = await a.get(intentId);
    assert.ok(['metricool_published', 'metricool_rejected_before_send'].includes(current.state));
    assert.equal(current.revision, 1);
    assert.equal(current.history.filter(event => ['metricool_published', 'metricool_rejected_before_send'].includes(event.type)).length, 1);
  } finally { rmSync(f.directory, { recursive: true, force: true }); }
});

test('verified transitions block when a store lacks atomic compare-and-commit capability', async () => {
  const f = fileStores();
  try {
    let verifierCalls = 0;
    const unmarkedStore = { read: () => f.a.read(), update: mutator => f.a.update(mutator) };
    const svc = createMetricoolBufferIntentService({
      store: unmarkedStore,
      verifyProviderOutcome: async () => { verifierCalls += 1; return true; }
    });
    await svc.create({ intentId, sourceId, bufferPayload: payload });
    await assert.rejects(svc.recordMetricoolOutcome({ intentId, outcome: 'published' }), expectCode('atomic_update_unavailable'));
    assert.equal(verifierCalls, 0);
    assert.equal((await f.a.read()).intents[intentId].state, 'metricool_pending');
  } finally { rmSync(f.directory, { recursive: true, force: true }); }
});
