import test from 'node:test';
import assert from 'node:assert/strict';
import { advancingClock, EncryptedBufferFileStore, expectCode, fileStores, intentId, payload, readFileSync, rmSync, secret, service, sourceId } from './metricool-buffer-intent-helpers.js';

test('persists immutable intent, deduplicates creation, and refuses payload changes',async()=>{
  const f=fileStores();
  try{
    const svc=service(f.a);
    const first=await svc.create({intentId,sourceId,bufferPayload:payload});
    const replay=await service(f.b).create({intentId,sourceId,bufferPayload:{...payload,asset:{kind:'video',id:'asset_123'}}});
    assert.equal(first.state,'metricool_pending');
    assert.equal(first.payloadHash,replay.payloadHash);
    assert.deepEqual(replay.bufferPayload,payload);
    await assert.rejects(svc.create({intentId,sourceId,bufferPayload:{...payload,text:'different'}}),expectCode('idempotency_conflict'));
    assert.equal((await f.a.read()).intents[intentId].state,'metricool_pending');
    assert.doesNotMatch(readFileSync(f.filePath,'utf8'),/Vídeo revisado/,'the encrypted file must not expose the draft');
  }finally{rmSync(f.directory,{recursive:true,force:true});}
});

test('explicit content-bound consent and concurrent claims persist exactly one attempt',async()=>{
  const f=fileStores();
  try{
    const a=service(f.a), b=service(f.b);
    await a.create({intentId,sourceId,bufferPayload:payload});
    await a.recordMetricoolOutcome({intentId,outcome:'rejected_before_send',evidenceRef:'metricool-response-7'});
    const phrase=await b.getFallbackConsentChallenge(intentId);
    await assert.rejects(a.authorizeFallback({intentId,typedConfirmation:'yes'}),expectCode('consent_required'));
    await assert.rejects(a.claimFallback({intentId,attemptId:'attempt-0001'}),expectCode('fallback_not_authorized'));
    await a.authorizeFallback({intentId,typedConfirmation:phrase});
    const claims=await Promise.allSettled([
      a.claimFallback({intentId,attemptId:'attempt-0001'}),
      b.claimFallback({intentId,attemptId:'attempt-0001'})
    ]);
    assert.equal(claims.filter(claim=>claim.status==='fulfilled').length,1,'exactly one concurrent caller receives a claim');
    assert.equal(claims.filter(claim=>claim.status==='rejected').length,1,'duplicate caller receives an explicit error');
    const rejected=claims.find(claim=>claim.status==='rejected');
    assert.equal(rejected.reason.code,'attempt_already_claimed');
    const successful=claims.find(claim=>claim.status==='fulfilled').value;
    assert.equal(successful.payloadHash,(await a.get(intentId)).payloadHash);
    assert.equal(Object.hasOwn(successful,'bufferPayload'),false,'claim does not hand content to any provider adapter');
    assert.equal(Object.hasOwn(successful,'alreadyClaimed'),false,'claim result cannot imply a second dispatch is safe');
    await assert.rejects(b.claimFallback({intentId,attemptId:'attempt-0002'}),expectCode('fallback_not_authorized'));
    const persisted=await service(new EncryptedBufferFileStore({filePath:f.filePath,secret})).get(intentId);
    assert.equal(persisted.state,'buffer_submission_claimed');
    assert.equal(persisted.history.filter(event=>event.type==='buffer_attempt_claimed').length,1);
    assert.equal(persisted.fallbackAttempt.attemptId,'attempt-0001');
  }finally{rmSync(f.directory,{recursive:true,force:true});}
});

test('Metricool success is terminal; timeout pauses before consent or fallback',async()=>{
  const f=fileStores();
  try{
    const a=service(f.a);
    await a.create({intentId,sourceId,bufferPayload:payload});
    await a.recordMetricoolOutcome({intentId,outcome:'published'});
    await assert.rejects(a.getFallbackConsentChallenge(intentId),expectCode('fallback_not_eligible'));
    await assert.rejects(a.recordMetricoolOutcome({intentId,outcome:'ambiguous'}),expectCode('invalid_transition'));
    const second='metricool-intent-0002';
    await a.create({intentId:second,sourceId:'metricool-post-0002',bufferPayload:payload});
    await a.recordMetricoolOutcome({intentId:second,outcome:'timeout'});
    assert.equal((await a.get(second)).state,'reconciliation_required');
    await assert.rejects(a.getFallbackConsentChallenge(second),expectCode('fallback_not_eligible'));
    await assert.rejects(a.authorizeFallback({intentId:second,typedConfirmation:'PUBLICAR NO BUFFER'}),expectCode('fallback_not_eligible'));
  }finally{rmSync(f.directory,{recursive:true,force:true});}
});

test('ambiguous Buffer result pauses, manual no-post reconciliation requires fresh consent',async()=>{
  const f=fileStores();
  try{
    const svc=service(f.a);
    await svc.create({intentId,sourceId,bufferPayload:payload});
    await svc.recordMetricoolOutcome({intentId,outcome:'rejected_before_send',evidenceRef:'metricool-409'});
    const consent=await svc.getFallbackConsentChallenge(intentId);
    await svc.authorizeFallback({intentId,typedConfirmation:consent});
    await svc.claimFallback({intentId,attemptId:'attempt-0001'});
    await svc.recordBufferOutcome({intentId,attemptId:'attempt-0001',outcome:'network_error'});
    assert.equal((await svc.get(intentId)).state,'reconciliation_required');
    await assert.rejects(svc.claimFallback({intentId,attemptId:'attempt-0002'}),expectCode('fallback_not_authorized'));
    const reconcile=await svc.getReconciliationChallenge(intentId,'no_publication_verified');
    await assert.rejects(svc.reconcile({intentId,resolution:'no_publication_verified',typedConfirmation:'confirmed',evidenceRef:'checked-buffer'}),expectCode('invalid_reconciliation'));
    await svc.reconcile({intentId,resolution:'no_publication_verified',typedConfirmation:reconcile,evidenceRef:'manual-check-2026-12-11'});
    assert.equal((await svc.get(intentId)).state,'fallback_needs_consent');
    const freshConsent=await svc.getFallbackConsentChallenge(intentId);
    await svc.authorizeFallback({intentId,typedConfirmation:freshConsent});
    await svc.claimFallback({intentId,attemptId:'attempt-0002'});
    await svc.recordBufferOutcome({intentId,attemptId:'attempt-0002',outcome:'accepted',providerPostId:'buffer-post-77'});
    assert.equal((await svc.get(intentId)).state,'buffer_accepted');
    await assert.rejects(svc.claimFallback({intentId,attemptId:'attempt-0003'}),expectCode('fallback_not_authorized'));
  }finally{rmSync(f.directory,{recursive:true,force:true});}
});
