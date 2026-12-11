import test from 'node:test';
import assert from 'node:assert/strict';
import { advancingClock, EncryptedBufferFileStore, expectCode, fileStores, intentId, payload, readFileSync, rmSync, secret, service, sourceId } from './metricool-buffer-intent-helpers.js';

test('crash before or after Buffer send remains ambiguous, preserves attempt, and blocks callbacks/retry',async()=>{
  for(const crashPoint of ['before-send','after-send-response-lost']){
    const f=fileStores();
    try{
      const id=crashPoint==='before-send'?'metricool-crash-before-0001':'metricool-crash-after-0001';
      const svc=service(f.a);
      await svc.create({intentId:id,sourceId:`source-${crashPoint}`,bufferPayload:payload});
      await svc.recordMetricoolOutcome({intentId:id,outcome:'rejected_before_send',evidenceRef:'declared-metricool-response'});
      await svc.authorizeFallback({intentId:id,typedConfirmation:await svc.getFallbackConsentChallenge(id)});
      await svc.claimFallback({intentId:id,attemptId:`attempt-${crashPoint}`});
      // Both crash points persist the same claim. Recovery cannot infer whether the
      // HTTP request left the process or whether Buffer accepted it.
      const restarted=service(f.b);
      const challenge=await restarted.getRecoveryChallenge(id);
      await restarted.recoverStuckIntent({intentId:id,typedConfirmation:challenge});
      const paused=await restarted.get(id);
      assert.equal(paused.state,'reconciliation_required',crashPoint);
      assert.equal(paused.pause.provider,'buffer');
      assert.equal(paused.pause.outcome,'manual_recovery_requested');
      assert.equal(paused.fallbackAttempt.attemptId,`attempt-${crashPoint}`,'attempt watermark survives recovery');
      assert.equal(paused.history.filter(event=>event.type==='buffer_attempt_claimed').length,1);
      assert.equal(paused.history.some(event=>event.type==='buffer_rejected_before_send'),false);
      assert.equal(paused.history.some(event=>event.type==='buffer_accepted'),false);
      await assert.rejects(
        svc.recordBufferOutcome({intentId:id,attemptId:`attempt-${crashPoint}`,outcome:'accepted',providerPostId:'late-buffer-post'}),
        expectCode('attempt_mismatch')
      );
      await assert.rejects(restarted.claimFallback({intentId:id,attemptId:`retry-${crashPoint}`}),expectCode('fallback_not_authorized'));
      assert.equal((await restarted.get(id)).state,'reconciliation_required');
      assert.equal((await restarted.get(id)).history.filter(event=>event.type==='buffer_attempt_claimed').length,1);
      await assert.rejects(restarted.getReconciliationChallenge(id,'no_publication_verified'),expectCode('invalid_reconciliation'));
      await assert.rejects(restarted.reconcile({intentId:id,resolution:'no_publication_verified',typedConfirmation:'typed',evidenceRef:`manual-review-${crashPoint}`}),expectCode('invalid_reconciliation'));
      await assert.rejects(restarted.authorizeFallback({intentId:id,typedConfirmation:'PUBLICAR NO BUFFER'}),expectCode('fallback_not_eligible'));
      await assert.rejects(restarted.claimFallback({intentId:id,attemptId:`retry-${crashPoint}`}),expectCode('fallback_not_authorized'));
      const stillPaused=await restarted.get(id);
      assert.equal(stillPaused.state,'reconciliation_required');
      assert.equal(stillPaused.fallbackAttempt.sequence,1,'a crash/timeout never permits a second attempt');
      assert.equal(stillPaused.history.filter(event=>event.type==='manual_recovery_to_reconciliation').length,1);
      await f.a.update(async state=>{
        const recovery=state.intents[id].history.find(event=>event.type==='manual_recovery_to_reconciliation');
        recovery.provider='metricool';
      });
      await assert.rejects(restarted.get(id),expectCode('corrupt_intent'),'validator rejects forged recovery provider in event history');
    }finally{rmSync(f.directory,{recursive:true,force:true});}
  }
});

test('reconciliation accepts evidence only for the provider recorded on the intent',async()=>{
  const f=fileStores();
  try{
    const svc=service(f.a);
    const metricoolId='metricool-provider-check-01';
    const bufferId='buffer-provider-check-01';
    await svc.create({intentId:metricoolId,sourceId:'metricool-source-check-1',bufferPayload:payload});
    await svc.recordMetricoolOutcome({intentId:metricoolId,outcome:'timeout'});
    const metricoolIntent=await svc.get(metricoolId);
    await assert.rejects(svc.getReconciliationChallenge(metricoolId,'buffer_accepted'),expectCode('invalid_reconciliation'));
    await assert.rejects(svc.reconcile({
      intentId:metricoolId,
      resolution:'buffer_accepted',
      typedConfirmation:`CONCILIAR INTENÇÃO ${metricoolId} ${metricoolIntent.payloadHash.slice(0,12)} buffer_accepted`,
      evidenceRef:'human-reference'
    }),expectCode('invalid_reconciliation'));
    assert.equal((await svc.get(metricoolId)).state,'reconciliation_required');

    await svc.create({intentId:bufferId,sourceId:'metricool-source-check-2',bufferPayload:payload});
    await svc.recordMetricoolOutcome({intentId:bufferId,outcome:'rejected_before_send',evidenceRef:'declared-metricool-rejection'});
    await svc.authorizeFallback({intentId:bufferId,typedConfirmation:await svc.getFallbackConsentChallenge(bufferId)});
    await svc.claimFallback({intentId:bufferId,attemptId:'buffer-provider-attempt'});
    await svc.recordBufferOutcome({intentId:bufferId,attemptId:'buffer-provider-attempt',outcome:'network_error'});
    const bufferIntent=await svc.get(bufferId);
    await assert.rejects(svc.getReconciliationChallenge(bufferId,'metricool_published'),expectCode('invalid_reconciliation'));
    await assert.rejects(svc.reconcile({
      intentId:bufferId,
      resolution:'metricool_published',
      typedConfirmation:`CONCILIAR INTENÇÃO ${bufferId} ${bufferIntent.payloadHash.slice(0,12)} metricool_published`,
      evidenceRef:'human-reference'
    }),expectCode('invalid_reconciliation'));
    assert.equal((await svc.get(bufferId)).state,'reconciliation_required');
  }finally{rmSync(f.directory,{recursive:true,force:true});}
});

test('definitive pre-send Buffer rejection is recorded but never retried automatically',async()=>{
  const f=fileStores();
  try{
    const svc=service(f.a);
    await svc.create({intentId,sourceId,bufferPayload:payload});
    await svc.recordMetricoolOutcome({intentId,outcome:'rejected_before_send',evidenceRef:'metricool-4xx'});
    await svc.authorizeFallback({intentId,typedConfirmation:await svc.getFallbackConsentChallenge(intentId)});
    await svc.claimFallback({intentId,attemptId:'attempt-0001'});
    await assert.rejects(svc.recordBufferOutcome({intentId,attemptId:'attempt-0001',outcome:'rejected_before_send'}),expectCode('evidence_required'));
    await svc.recordBufferOutcome({intentId,attemptId:'attempt-0001',outcome:'rejected_before_send',evidenceRef:'buffer-validation-400'});
    assert.equal((await svc.get(intentId)).state,'buffer_rejected_before_send');
    await assert.rejects(svc.claimFallback({intentId,attemptId:'attempt-0002'}),expectCode('fallback_not_authorized'));
  }finally{rmSync(f.directory,{recursive:true,force:true});}
});
