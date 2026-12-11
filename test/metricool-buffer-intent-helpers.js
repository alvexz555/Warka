import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EncryptedBufferFileStore } from '../server/buffer-store.js';
import { BufferFallbackIntentError, createMetricoolBufferIntentService } from '../server/metricool-buffer-intent.js';

export { readFileSync, rmSync, EncryptedBufferFileStore };

export const secret='test-only-buffer-encryption-secret-32-bytes';
export const intentId='metricool-intent-0001';
export const sourceId='metricool-post-0001';
export const payload={organizationId:'org-1',channelId:'ig-1',text:'Vídeo revisado; legenda imutável.',mode:'addToQueue',schedulingType:'notification',asset:{id:'asset_123',kind:'video'}};
export function fileStores(){
  const directory=mkdtempSync(join(tmpdir(),'warka-fallback-intent-'));
  const filePath=join(directory,'state.enc');
  return {directory,filePath,a:new EncryptedBufferFileStore({filePath,secret}),b:new EncryptedBufferFileStore({filePath,secret})};
}
// Test-only verifier: models a trusted adapter for transition tests; it performs
// no network access and is never installed by server code. Security tests below
// construct the service without any verifier.
export function service(store,clock){return createMetricoolBufferIntentService({store,verifyProviderOutcome:async()=>true,...(clock?{clock}:{})});}
export function advancingClock(){let milliseconds=Date.parse('2026-12-11T15:00:00.000Z');return ()=>new Date(milliseconds++);}
export function expectCode(code){return error=>error instanceof BufferFallbackIntentError&&error.code===code;}
