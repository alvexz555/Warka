import test from 'node:test';
import assert from 'node:assert/strict';
import { advancingClock, EncryptedBufferFileStore, expectCode, fileStores, intentId, payload, readFileSync, rmSync, secret, service, sourceId } from './metricool-buffer-intent-helpers.js';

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

test('source and destination are unique; concurrent creators cannot duplicate the intent',async()=>{
  const f=fileStores();
  try{
    const a=service(f.a), b=service(f.b);
    await a.create({intentId:'metricool-intent-1001',sourceId:'metricool-post-1001',bufferPayload:payload});
    const replay=await b.create({intentId:'metricool-intent-1001',sourceId:'metricool-post-1001',bufferPayload:{...payload}});
    assert.equal(replay.intentId,'metricool-intent-1001','same identity and content remain idempotent');
    await assert.rejects(
      b.create({intentId:'metricool-intent-1002',sourceId:'metricool-post-1001',bufferPayload:{...payload,text:'Conteúdo diferente'}}),
      expectCode('source_destination_conflict')
    );

    await a.create({intentId:'metricool-intent-1003',sourceId:'metricool-post-1001',bufferPayload:{...payload,channelId:'ig-2'}});
    await b.create({intentId:'metricool-intent-1004',sourceId:'metricool-post-1002',bufferPayload:payload});
    const stored=await f.a.read();
    assert.equal(Object.keys(stored.intents).length,3,'a source may target another channel and another source may use the same channel');
  }finally{rmSync(f.directory,{recursive:true,force:true});}
});

test('different intent IDs racing for one source and destination persist only one',async()=>{
  const f=fileStores();
  try{
    const a=service(f.a), b=service(f.b);
    const outcomes=await Promise.allSettled([
      a.create({intentId:'metricool-intent-2001',sourceId:'metricool-post-2001',bufferPayload:payload}),
      b.create({intentId:'metricool-intent-2002',sourceId:'metricool-post-2001',bufferPayload:{...payload,text:'Outra legenda'}})
    ]);
    assert.equal(outcomes.filter(result=>result.status==='fulfilled').length,1);
    const rejected=outcomes.find(result=>result.status==='rejected');
    assert.ok(expectCode('source_destination_conflict')(rejected.reason));
    assert.equal(Object.keys((await f.a.read()).intents).length,1);
  }finally{rmSync(f.directory,{recursive:true,force:true});}
});

test('creation fails closed when an unrelated stored intent is malformed',async()=>{
  const f=fileStores();
  try{
    await service(f.a).create({intentId:'metricool-intent-3001',sourceId:'metricool-post-3001',bufferPayload:payload});
    await f.a.update(async state=>{state.intents['metricool-intent-3001'].bufferPayload.unexpected='tampered';});
    await assert.rejects(
      service(f.b).create({intentId:'metricool-intent-3002',sourceId:'metricool-post-3002',bufferPayload:payload}),
      expectCode('corrupt_intent')
    );
    assert.equal(Object.keys((await f.a.read()).intents).length,1);
  }finally{rmSync(f.directory,{recursive:true,force:true});}
});

test('reads reject accepted state without a provider post ID even when the payload hash is intact',async()=>{
  const f=fileStores();
  try{
    const svc=service(f.a);
    await svc.create({intentId,sourceId,bufferPayload:payload});
    await svc.recordMetricoolOutcome({intentId,outcome:'rejected_before_send',evidenceRef:'metricool-409'});
    await svc.authorizeFallback({intentId,typedConfirmation:await svc.getFallbackConsentChallenge(intentId)});
    await svc.claimFallback({intentId,attemptId:'attempt-0001'});
    await svc.recordBufferOutcome({intentId,attemptId:'attempt-0001',outcome:'accepted',providerPostId:'buffer-post-77'});
    const originalHash=(await f.a.read()).intents[intentId].payloadHash;

    await f.a.update(async state=>{delete state.intents[intentId].bufferPostId;});

    const tampered=(await f.a.read()).intents[intentId];
    assert.equal(tampered.payloadHash,originalHash,'the payload hash remains valid and unchanged');
    await assert.rejects(svc.get(intentId),expectCode('corrupt_intent'));
  }finally{rmSync(f.directory,{recursive:true,force:true});}
});

test('reads reject state/history disagreement and forged accepted fields with a valid hash',async()=>{
  const f=fileStores();
  try{
    const svc=service(f.a);
    await svc.create({intentId,sourceId,bufferPayload:payload});
    const originalHash=(await f.a.read()).intents[intentId].payloadHash;

    await f.a.update(async state=>{
      state.intents[intentId].state='buffer_accepted';
      state.intents[intentId].bufferPostId='buffer-post-forged';
    });

    const tampered=(await f.a.read()).intents[intentId];
    assert.equal(tampered.payloadHash,originalHash,'the payload hash remains valid and unchanged');
    await assert.rejects(svc.get(intentId),expectCode('corrupt_intent'));
  }finally{rmSync(f.directory,{recursive:true,force:true});}
});

test('recovered Buffer attempt may be reconciled without inventing a provider post ID',async()=>{
  const f=fileStores();
  try{
    const svc=service(f.a);
    await svc.create({intentId,sourceId,bufferPayload:payload});
    await svc.recordMetricoolOutcome({intentId,outcome:'rejected_before_send',evidenceRef:'metricool-409'});
    await svc.authorizeFallback({intentId,typedConfirmation:await svc.getFallbackConsentChallenge(intentId)});
    await svc.claimFallback({intentId,attemptId:'attempt-0001'});
    await svc.recordBufferOutcome({intentId,attemptId:'attempt-0001',outcome:'network_error'});
    await svc.reconcile({
      intentId,
      resolution:'buffer_accepted',
      typedConfirmation:await svc.getReconciliationChallenge(intentId,'buffer_accepted'),
      evidenceRef:'manual-buffer-review-1'
    });

    const reconciled=await svc.get(intentId);
    assert.equal(reconciled.state,'buffer_accepted');
    assert.equal(Object.hasOwn(reconciled,'bufferPostId'),false,'human evidence supports this existing reconciliation path');
  }finally{rmSync(f.directory,{recursive:true,force:true});}
});
