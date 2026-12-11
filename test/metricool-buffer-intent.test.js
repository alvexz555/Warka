import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EncryptedBufferFileStore } from '../server/buffer-store.js';
import { BufferFallbackIntentError, createMetricoolBufferIntentService } from '../server/metricool-buffer-intent.js';

const secret='test-only-buffer-encryption-secret-32-bytes';
const intentId='metricool-intent-0001';
const sourceId='metricool-post-0001';
const payload={organizationId:'org-1',channelId:'ig-1',text:'Vídeo revisado; legenda imutável.',mode:'addToQueue',schedulingType:'notification',asset:{id:'asset_123',kind:'video'}};
function fileStores(){
  const directory=mkdtempSync(join(tmpdir(),'warka-fallback-intent-'));
  const filePath=join(directory,'state.enc');
  return {directory,filePath,a:new EncryptedBufferFileStore({filePath,secret}),b:new EncryptedBufferFileStore({filePath,secret})};
}
function service(store){return createMetricoolBufferIntentService({store});}
function expectCode(code){return error=>error instanceof BufferFallbackIntentError&&error.code===code;}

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
    const claims=await Promise.all([
      a.claimFallback({intentId,attemptId:'attempt-0001'}),
      b.claimFallback({intentId,attemptId:'attempt-0001'})
    ]);
    assert.equal(claims.filter(claim=>!claim.alreadyClaimed).length,1);
    assert.equal(claims.filter(claim=>claim.alreadyClaimed).length,1);
    assert.equal(claims[0].payloadHash,(await a.get(intentId)).payloadHash);
    assert.equal(Object.hasOwn(claims[0],'bufferPayload'),false,'claim does not hand content to any provider adapter');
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

test('scheduled payload validation and exact confirmation guard fail closed',async()=>{
  const f=fileStores();
  try{
    const svc=service(f.a);
    await assert.rejects(svc.create({intentId,sourceId,bufferPayload:{...payload,mode:'customScheduled',dueAt:'2026-02-30T10:00:00Z'}}),expectCode('invalid_payload'));
    const scheduled={...payload,mode:'customScheduled',dueAt:'2027-01-01T10:00:00.123Z'};
    await svc.create({intentId,sourceId,bufferPayload:scheduled});
    await svc.recordMetricoolOutcome({intentId,outcome:'rejected_before_send',evidenceRef:'reject-1'});
    const phrase=await svc.getFallbackConsentChallenge(intentId);
    await assert.rejects(svc.authorizeFallback({intentId,typedConfirmation:`${phrase} `}),expectCode('consent_required'));
  }finally{rmSync(f.directory,{recursive:true,force:true});}
});
