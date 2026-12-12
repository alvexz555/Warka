import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EncryptedBufferFileStore } from '../server/buffer-store.js';
import { runIdempotentBufferWrite } from '../server/buffer-idempotency.js';

const secret='test-only-buffer-encryption-secret-32-bytes';
const id='intent-2026-12-10-unique-000001';
const payload={organizationId:'org-1',channelId:'channel-1',text:'confidential post',mode:'addToQueue',schedulingType:'automatic'};
function stores(){
  const directory=mkdtempSync(join(tmpdir(),'warka-buffer-idempotency-'));
  const filePath=join(directory,'state.enc');
  return {directory,filePath,a:new EncryptedBufferFileStore({filePath,secret}),b:new EncryptedBufferFileStore({filePath,secret})};
}

test('parallel file-store instances claim an intent once and return the durable result',async()=>{
  const f=stores();let mutations=0;
  try{
    const attempts=await Promise.allSettled([
      runIdempotentBufferWrite({store:f.a,intentId:id,payload,execute:async()=>{mutations++;await new Promise(r=>setTimeout(r,35));return {post:{id:'p-1',text:payload.text,dueAt:null}};}}),
      runIdempotentBufferWrite({store:f.b,intentId:id,payload,execute:async()=>{mutations++;return {post:{id:'p-duplicate',text:payload.text,dueAt:null}};}})
    ]);
    assert.equal(mutations,1);
    assert.ok(attempts.filter(x=>x.status==='fulfilled').length>=1);
    for(const attempt of attempts)if(attempt.status==='rejected')assert.equal(attempt.reason.name,'BufferWriteIndeterminateError');
    for(const attempt of attempts)if(attempt.status==='fulfilled')assert.equal(attempt.value.post.id,'p-1');
    const result=await runIdempotentBufferWrite({store:f.b,intentId:id,payload,execute:async()=>{mutations++;throw Error('must not run');}});
    assert.equal(result.post.id,'p-1');
    assert.equal(mutations,1);
    assert.equal((await f.a.read()).intents[id].status,'completed');
    assert.doesNotMatch(readFileSync(f.filePath,'utf8'),/confidential post/);
  }finally{rmSync(f.directory,{recursive:true,force:true});}
});

test('same key with changed payload is rejected without executing a second mutation',async()=>{
  const f=stores();let mutations=0;
  try{
    await runIdempotentBufferWrite({store:f.a,intentId:id,payload,execute:async()=>{mutations++;return {post:{id:'p-2',text:payload.text,dueAt:null}};}});
    await assert.rejects(runIdempotentBufferWrite({store:f.b,intentId:id,payload:{...payload,text:'changed'},execute:async()=>{mutations++;}}),{name:'BufferIntentConflictError'});
    assert.equal(mutations,1);
  }finally{rmSync(f.directory,{recursive:true,force:true});}
});

test('indeterminate and crash-left in-progress intents remain fail-closed',async()=>{
  const f=stores();let mutations=0;
  try{
    await assert.rejects(runIdempotentBufferWrite({store:f.a,intentId:id,payload,execute:async()=>{mutations++;const error=new Error('lost response');error.name='BufferWriteIndeterminateError';throw error;}}),{name:'BufferWriteIndeterminateError'});
    await assert.rejects(runIdempotentBufferWrite({store:f.b,intentId:id,payload,execute:async()=>{mutations++;}}),{name:'BufferWriteIndeterminateError'});
    const crashed='intent-crash-record-000001';
    await f.a.update(state=>{state.intents[crashed]={fingerprint:'a'.repeat(64),status:'in_progress',created_at:1};});
    await assert.rejects(runIdempotentBufferWrite({store:f.b,intentId:crashed,payload,execute:async()=>{mutations++;}}),{name:'BufferIntentConflictError'});
    assert.equal(mutations,1);
    assert.equal((await f.a.read()).intents[id].status,'indeterminate');
    assert.equal((await f.a.read()).intents[crashed].status,'in_progress');
  }finally{rmSync(f.directory,{recursive:true,force:true});}
});

test('completed intent recreates only when verification proves the post is gone',async()=>{
  const f=stores();let mutations=0;
  const execute=async()=>{mutations++;return {post:{id:`p-${mutations}`,text:payload.text,dueAt:null}};};
  try{
    const first=await runIdempotentBufferWrite({store:f.a,intentId:id,payload,execute,verifyCompleted:async()=>true});
    assert.equal(first.post.id,'p-1');
    // Still in the queue: prior result, no second mutation.
    const again=await runIdempotentBufferWrite({store:f.b,intentId:id,payload,execute,verifyCompleted:async()=>true});
    assert.equal(again.post.id,'p-1');
    assert.equal(mutations,1);
    // Deleted from the queue: recreated under the same intent, even if the
    // payload changed (notification -> automatic after channel reconnect).
    const recreated=await runIdempotentBufferWrite({store:f.b,intentId:id,
      payload:{...payload,schedulingType:'notification'},execute,verifyCompleted:async()=>false});
    assert.equal(recreated.post.id,'p-2');
    assert.equal(mutations,2);
    // Verification failure fails closed: no creation.
    await assert.rejects(runIdempotentBufferWrite({store:f.b,intentId:id,payload,execute,
      verifyCompleted:async()=>{throw new Error('transient');}}),{name:'BufferQueueVerificationError'});
    assert.equal(mutations,2);
  }finally{rmSync(f.directory,{recursive:true,force:true});}
});
