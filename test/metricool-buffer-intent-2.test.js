import test from 'node:test';
import assert from 'node:assert/strict';
import { advancingClock, EncryptedBufferFileStore, expectCode, fileStores, intentId, payload, readFileSync, rmSync, secret, service, sourceId } from './metricool-buffer-intent-helpers.js';

test('reconciled fallback never reuses an attempt ID or accepts its delayed callback',async()=>{
  const f=fileStores();
  try{
    const svc=service(f.a);
    await svc.create({intentId,sourceId,bufferPayload:payload});
    await svc.recordMetricoolOutcome({intentId,outcome:'rejected_before_send',evidenceRef:'metricool-409'});
    await svc.authorizeFallback({intentId,typedConfirmation:await svc.getFallbackConsentChallenge(intentId)});
    await svc.claimFallback({intentId,attemptId:'attempt-0001'});
    assert.equal((await svc.get(intentId)).fallbackAttempt.sequence,1);
    await svc.recordBufferOutcome({intentId,attemptId:'attempt-0001',outcome:'network_error'});
    await svc.reconcile({
      intentId,
      resolution:'no_publication_verified',
      typedConfirmation:await svc.getReconciliationChallenge(intentId,'no_publication_verified'),
      evidenceRef:'manual-review-1'
    });
    await svc.authorizeFallback({intentId,typedConfirmation:await svc.getFallbackConsentChallenge(intentId)});
    await assert.rejects(svc.claimFallback({intentId,attemptId:'attempt-0001'}),expectCode('attempt_reused'));
    await svc.claimFallback({intentId,attemptId:'attempt-0002'});
    assert.equal((await svc.get(intentId)).fallbackAttempt.sequence,2);
    await assert.rejects(
      svc.recordBufferOutcome({intentId,attemptId:'attempt-0001',outcome:'accepted',providerPostId:'late-old-post'}),
      expectCode('attempt_mismatch')
    );
    const persisted=await svc.get(intentId);
    assert.equal(persisted.state,'buffer_submission_claimed');
    assert.equal(persisted.fallbackAttempt.attemptId,'attempt-0002');
    assert.equal(persisted.history.filter(event=>event.type==='buffer_attempt_claimed').length,2);
  }finally{rmSync(f.directory,{recursive:true,force:true});}
});

test('explicit crash recovery only pauses Metricool and blocks a delayed callback',async()=>{
  const f=fileStores();
  try{
    const svc=service(f.a);
    await svc.create({intentId,sourceId,bufferPayload:payload});
    const restarted=service(f.b);
    const challenge=await restarted.getRecoveryChallenge(intentId);
    await assert.rejects(
      restarted.recoverStuckIntent({intentId,typedConfirmation:'recover'}),
      expectCode('invalid_recovery')
    );
    assert.equal((await svc.get(intentId)).state,'metricool_pending','no caller control means no transition');

    await restarted.recoverStuckIntent({intentId,typedConfirmation:challenge});
    const paused=await restarted.get(intentId);
    assert.equal(paused.state,'reconciliation_required');
    assert.equal(paused.pause.provider,'metricool');
    assert.equal(paused.pause.outcome,'manual_recovery_requested');
    assert.equal(paused.fallbackConsent,null);
    assert.equal(paused.history.some(event=>event.type==='metricool_rejected_before_send'),false);
    assert.equal(paused.history.some(event=>event.type==='metricool_published'),false);
    assert.equal(paused.history.some(event=>event.type==='metricool_ambiguous'),false);
    await assert.rejects(restarted.getFallbackConsentChallenge(intentId),expectCode('fallback_not_eligible'));
    await assert.rejects(restarted.claimFallback({intentId,attemptId:'attempt-0001'}),expectCode('fallback_not_authorized'));
    const noPostChallenge=await restarted.getReconciliationChallenge(intentId,'no_publication_verified');
    await assert.rejects(restarted.reconcile({intentId,resolution:'no_publication_verified',typedConfirmation:noPostChallenge}),expectCode('invalid_reconciliation'));
    await assert.rejects(svc.recordMetricoolOutcome({intentId,outcome:'published'}),expectCode('invalid_transition'));
    assert.equal((await restarted.get(intentId)).state,'reconciliation_required','late provider callback cannot unlock or overwrite recovery');
    await restarted.reconcile({
      intentId,
      resolution:'metricool_published',
      typedConfirmation:await restarted.getReconciliationChallenge(intentId,'metricool_published'),
      evidenceRef:'manual-metricool-review'
    });
    const resolved=await restarted.get(intentId);
    assert.equal(resolved.state,'metricool_published','validator replays recovery followed by provider-matched human reconciliation');
    assert.equal(resolved.history.filter(event=>event.type==='manual_recovery_to_reconciliation').length,1);
  }finally{rmSync(f.directory,{recursive:true,force:true});}
});

test('advancing clock keeps recovery and reconciliation valid for both providers',async()=>{
  const f=fileStores();
  try{
    const metricoolClock=advancingClock();
    const metricool=service(f.a,metricoolClock);
    const metricoolId='clock-metricool-recovery-01';
    await metricool.create({intentId:metricoolId,sourceId:'clock-metricool-source',bufferPayload:payload});
    const restartedMetricool=service(f.b,metricoolClock);
    await restartedMetricool.recoverStuckIntent({
      intentId:metricoolId,
      typedConfirmation:await restartedMetricool.getRecoveryChallenge(metricoolId)
    });
    assert.equal((await restartedMetricool.get(metricoolId)).pause.provider,'metricool');
    await restartedMetricool.reconcile({
      intentId:metricoolId,
      resolution:'metricool_published',
      typedConfirmation:await restartedMetricool.getReconciliationChallenge(metricoolId,'metricool_published'),
      evidenceRef:'clock-metricool-manual-review'
    });
    assert.equal((await restartedMetricool.get(metricoolId)).state,'metricool_published');

    const bufferClock=advancingClock();
    const buffer=service(f.a,bufferClock);
    const bufferId='clock-buffer-recovery-0001';
    await buffer.create({intentId:bufferId,sourceId:'clock-buffer-source',bufferPayload:payload});
    await buffer.recordMetricoolOutcome({intentId:bufferId,outcome:'rejected_before_send',evidenceRef:'clock-metricool-rejection'});
    await buffer.authorizeFallback({intentId:bufferId,typedConfirmation:await buffer.getFallbackConsentChallenge(bufferId)});
    await buffer.claimFallback({intentId:bufferId,attemptId:'clock-buffer-attempt-01'});
    const restartedBuffer=service(f.b,bufferClock);
    await restartedBuffer.recoverStuckIntent({
      intentId:bufferId,
      typedConfirmation:await restartedBuffer.getRecoveryChallenge(bufferId)
    });
    assert.equal((await restartedBuffer.get(bufferId)).pause.provider,'buffer');
    await restartedBuffer.reconcile({
      intentId:bufferId,
      resolution:'no_publication_verified',
      typedConfirmation:await restartedBuffer.getReconciliationChallenge(bufferId,'no_publication_verified'),
      evidenceRef:'clock-buffer-manual-no-post-review'
    });
    await restartedBuffer.authorizeFallback({intentId:bufferId,typedConfirmation:await restartedBuffer.getFallbackConsentChallenge(bufferId)});
    await restartedBuffer.claimFallback({intentId:bufferId,attemptId:'clock-buffer-attempt-02'});
    await restartedBuffer.recordBufferOutcome({
      intentId:bufferId,attemptId:'clock-buffer-attempt-02',outcome:'accepted',providerPostId:'clock-buffer-post-01'
    });
    assert.equal((await restartedBuffer.get(bufferId)).state,'buffer_accepted');
  }finally{rmSync(f.directory,{recursive:true,force:true});}
});
