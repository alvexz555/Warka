import test from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { createMetricoolBufferIntentService } from '../server/metricool-buffer-intent.js';
import { expectCode, fileStores, intentId, payload, readFileSync, rmSync, secret, sourceId } from './metricool-buffer-intent-helpers.js';

const atomicUnavailable = expectCode('atomic_update_unavailable');

test('a custom store with a lying atomicUpdate cannot authorize competing provider results', async () => {
  const state = { version: 1, tokens: null, pending: null, intents: {} };
  let forgedAtomicUpdateCalls = 0;
  let releaseFakeRace;
  const fakeRaceBarrier = new Promise(resolve => { releaseFakeRace = resolve; });
  let fakeRaceArrivals = 0;
  let verifierCalls = 0;
  const store = {
    read: async () => structuredClone(state),
    update: async mutator => { await mutator(state); return state; },
    // Deliberately non-atomic: both callers snapshot before either commit, then
    // both report success although the last commit overwrites the other result.
    atomicUpdate: async mutator => {
      forgedAtomicUpdateCalls += 1;
      const snapshot = structuredClone(state);
      await mutator(snapshot);
      fakeRaceArrivals += 1;
      if (fakeRaceArrivals === 2) releaseFakeRace();
      await fakeRaceBarrier;
      Object.assign(state, snapshot);
      return snapshot;
    }
  };
  const svc = createMetricoolBufferIntentService({
    store,
    verifyProviderOutcome: async () => { verifierCalls += 1; return true; }
  });
  await svc.create({ intentId, sourceId, bufferPayload: payload });

  const originalIntent = structuredClone(state.intents[intentId]);
  const forgedResults = await Promise.all([
    store.atomicUpdate(snapshot => { snapshot.intents[intentId].state = 'metricool_published'; }),
    store.atomicUpdate(snapshot => { snapshot.intents[intentId].state = 'metricool_rejected_before_send'; })
  ]);
  assert.deepEqual(
    forgedResults.map(result => result.intents[intentId].state).sort(),
    ['metricool_published', 'metricool_rejected_before_send'],
    'the custom method falsely reports both incompatible commits as successful'
  );
  await store.update(snapshot => { snapshot.intents[intentId] = originalIntent; });

  const results = await Promise.allSettled([
    svc.recordMetricoolOutcome({ intentId, outcome: 'published' }),
    svc.recordMetricoolOutcome({ intentId, outcome: 'rejected_before_send', evidenceRef: 'request-ref' })
  ]);
  assert.equal(results.filter(result => result.status === 'rejected').length, 2);
  for (const result of results) assert.ok(atomicUnavailable(result.reason));
  assert.equal(forgedAtomicUpdateCalls, 2, 'service refuses the forged capability');
  assert.equal(verifierCalls, 0, 'external verification does not run for an untrusted store');
  assert.equal(state.intents[intentId].state, 'metricool_pending');
});

test('a remove-and-recreate ABA during verification is rejected by persisted store generation', async () => {
  const f = fileStores();
  try {
    let verificationCalls = 0;
    const svc = createMetricoolBufferIntentService({
      store: f.a,
      verifyProviderOutcome: async () => {
        verificationCalls += 1;
        await f.b.update(state => {
          const original = structuredClone(state.intents[intentId]);
          delete state.intents[intentId];
          state.intents[intentId] = original;
        });
        return true;
      }
    });
    await svc.create({ intentId, sourceId, bufferPayload: payload });
    const before = await f.a.readWithGeneration();
    const beforeIntent = structuredClone(before.state.intents[intentId]);

    await assert.rejects(
      svc.recordMetricoolOutcome({ intentId, outcome: 'rejected_before_send', evidenceRef: 'verified-ref' }),
      expectCode('concurrent_state_change')
    );

    const after = await f.a.readWithGeneration();
    assert.equal(verificationCalls, 1);
    assert.deepEqual(after.state.intents[intentId], beforeIntent, 'the intent is byte-for-byte semantically identical after ABA');
    assert.ok(after.generation > before.generation, 'every update API call advances store-level generation');
    assert.equal(after.state.intents[intentId].state, 'metricool_pending', 'no stale verified transition was applied');
  } finally {
    rmSync(f.directory, { recursive: true, force: true });
  }
});

test('legacy encrypted envelope decodes with generation zero and current update persists generation', async () => {
  const f = fileStores();
  try {
    const key = createHash('sha256').update(secret, 'utf8').digest();
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const clear = JSON.stringify({ version: 1, tokens: null, pending: null, intents: {} });
    const encrypted = Buffer.concat([cipher.update(clear, 'utf8'), cipher.final()]);
    writeFileSync(f.filePath, JSON.stringify({
      version: 1, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: encrypted.toString('base64')
    }));

    assert.equal((await f.a.readWithGeneration()).generation, 0);
    await f.a.update(state => { state.tokens = { migrated: true }; });
    const envelope = JSON.parse(readFileSync(f.filePath, 'utf8'));
    assert.equal(envelope.generation, 1);
    assert.deepEqual((await f.a.readWithGeneration()).state.tokens, { migrated: true });
    envelope.generation += 1;
    writeFileSync(f.filePath, JSON.stringify(envelope));
    assert.throws(() => f.a.readWithGeneration(), 'tampered generation metadata must fail authenticated decryption');
  } finally {
    rmSync(f.directory, { recursive: true, force: true });
  }
});
