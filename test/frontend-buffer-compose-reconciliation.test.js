import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source=readFileSync(new URL('../warka-buffer-compose.js',import.meta.url),'utf8')+'\n'+readFileSync(new URL('../warka-buffer-intent.js',import.meta.url),'utf8')+'\n'+readFileSync(new URL('../warka-buffer-submit-lock.js',import.meta.url),'utf8')+'\n'+readFileSync(new URL('../warka-buffer-submit.js',import.meta.url),'utf8')+'\n'+readFileSync(new URL('../warka-buffer-submit-ui.js',import.meta.url),'utf8');
const activeChannels={channels:[
  {id:'ch-1',name:'Conta segura',displayName:'Canal <img src=x>',service:'twitter',type:'profile',hasActiveMemberDevice:true,organizationId:'org-7'},
  {id:'ch-2',name:'Canal sem dispositivo',displayName:'Sem dispositivo',service:'facebook',type:'social',hasActiveMemberDevice:false,organizationId:'org-8'}
]};

class FakeElement{
  constructor(id=''){
    this.id=id;this.children=[];this.textContent='';this.value=id==='buffer-compose-mode'?'addToQueue':id==='buffer-compose-scheduling'?'automatic':'';
    this.disabled=false;this._checked=false;this.hidden=false;this.style={};this.listeners={};this.dataset={};
  }
  get checked(){return this._checked;}
  set checked(value){const changed=this._checked!==!!value;this._checked=!!value;if(changed&&this._checked&&this.listeners.change)for(const fn of this.listeners.change)fn({target:this,isTrusted:true});}
  replaceChildren(...children){this.children=[...children];if(this.id==='buffer-compose-channel')this.value='';}
  appendChild(child){this.children.push(child);return child;}
  addEventListener(name,fn){(this.listeners[name]||=[]).push(fn);}
}
function createLockManager(){
  let held=false;
  return {request(name,options,callback){assert.equal(name,'warka-buffer-compose-submit-v1');assert.equal(options.ifAvailable,true);if(held)return Promise.resolve(callback(null));held=true;return Promise.resolve().then(()=>callback({name})).finally(()=>{held=false;});}};
}
const ids=['buffer-compose-status','buffer-compose-load-channels','buffer-compose-channel','buffer-compose-text','buffer-compose-mode','buffer-compose-scheduling','buffer-compose-datetime','buffer-compose-datetime-wrap','buffer-compose-timezone','buffer-compose-delivery-note','buffer-compose-confirm','buffer-compose-submit','buffer-compose-reconcile','buffer-compose-reconcile-details','buffer-compose-reconcile-confirm','buffer-compose-reconcile-button'];
function createHarness(request=async()=>({post:{id:'post-9',text:'texto',dueAt:'2030-05-02T14:30:00.000Z'}}),storage=new Map(),locks=createLockManager()){
  const elements=Object.fromEntries(ids.map(id=>[id,new FakeElement(id)]));
  const calls=[];const timers=[];const storageListeners=[];const storageFaults={get:false,set:false,remove:false,failVerifyAfterResolution:false,resolutionWritten:false};
  const storageApi={getItem(key){if(storageFaults.get)throw new Error('storage read blocked');if(key==='warka-buffer-uncertain-intent-v1'&&storageFaults.failVerifyAfterResolution&&storageFaults.resolutionWritten){storageFaults.resolutionWritten=false;throw new Error('verification read failed');}return storage.has(key)?storage.get(key):null;},setItem(key,value){if(storageFaults.set)throw new Error('storage write blocked');storage.set(key,String(value));if(key==='warka-buffer-uncertain-intent-v1'&&storageFaults.failVerifyAfterResolution&&JSON.parse(String(value)).state==='reconciled')storageFaults.resolutionWritten=true;},removeItem(key){if(storageFaults.remove)throw new Error('storage remove blocked');storage.delete(key);}};
  const document={getElementById:id=>elements[id]||null,createElement:tag=>new FakeElement(tag)};
  const window={addEventListener(name,fn){if(name==='storage')storageListeners.push(fn);}};
  const context=vm.createContext({
    document,window,localStorage:storageApi,navigator:locks?{locks}: {},Date,Intl,Number,String,Array,Object,RegExp,JSON,Promise,Error,AbortController,
    setTimeout:fn=>{timers.push(fn);return timers.length;},clearTimeout:()=>{},
    bufferConnectionState:'connected',
    bufferRequest:async(path,options)=>{calls.push({path,options});return request(path,options);},
    setBufferState(state){context.bufferConnectionState=state;},updateBufferControls(){}
  });
  vm.runInContext(source+'\nglobalThis.api={loadBufferChannels,submitBufferCompose,bufferComposeBuildPayload,bufferComposeValidateChannels,bufferComposeRenderChannels,bufferComposeReconcileIntent,bufferComposeOnStorageChange,bufferComposeRunWithLock};',context);
  return {api:context.api,elements,calls,context,timers,storage,storageFaults,storageListeners,locks};
}
async function loadChannels(h){
  const original=h.context.bufferRequest;
  h.context.bufferRequest=async(path,options)=>{if(path==='/api/buffer/channels'){h.calls.push({path,options});return activeChannels;}return original(path,options);};
  return h.api.loadBufferChannels();
}

test('uncertain intent survives reload and explicit reconciliation never resends or reuses it',async()=>{
  const storage=new Map();
  const h=createHarness(async()=>{throw new Error('socket closed');},storage);
  await loadChannels(h);
  h.elements['buffer-compose-channel'].value='0';h.elements['buffer-compose-text'].value='segredo do post';h.elements['buffer-compose-confirm'].checked=true;
  const uncertain=await h.api.submitBufferCompose();
  assert.equal(uncertain.uncertain,true);
  const saved=JSON.parse(storage.get('warka-buffer-uncertain-intent-v1'));
  assert.equal(saved.channel,'Canal <img src=x>');assert.equal(saved.service,'twitter');
  assert.equal(saved.text,undefined);assert.equal(saved.token,undefined);
  const reloaded=createHarness(async()=>{throw new Error('must not call');},storage);
  assert.equal(reloaded.elements['buffer-compose-reconcile'].hidden,false);
  assert.match(reloaded.elements['buffer-compose-reconcile-details'].textContent,/Canal: Canal <img src=x> \(twitter\)/);
  assert.equal(reloaded.elements['buffer-compose-submit'].disabled,true);
  reloaded.elements['buffer-compose-reconcile-confirm'].checked=true;
  await reloaded.api.bufferComposeReconcileIntent();
  assert.equal(reloaded.elements['buffer-compose-reconcile-confirm'].checked,false);
  assert.equal(JSON.parse(storage.get('warka-buffer-uncertain-intent-v1')).state,'reconciled');
  assert.equal(reloaded.elements['buffer-compose-reconcile'].hidden,true);
  assert.match(reloaded.elements['buffer-compose-status'].textContent,/Somente novos envios foram liberados/);
  assert.equal((await reloaded.api.submitBufferCompose()).error,'confirmation required');
  assert.equal(reloaded.calls.filter(call=>call.path==='/api/buffer/posts').length,0);
});

test('storage failures fail closed and prevent post creation',async()=>{
  const h=createHarness();
  await loadChannels(h);
  h.elements['buffer-compose-channel'].value='0';h.elements['buffer-compose-text'].value='Olá';h.elements['buffer-compose-confirm'].checked=true;
  h.storageFaults.set=true;
  const result=await h.api.submitBufferCompose();
  assert.equal(result.error,'generation write failed');
  assert.equal(h.calls.filter(call=>call.path==='/api/buffer/posts').length,0);
  assert.match(h.elements['buffer-compose-status'].textContent,/Nenhuma solicitação foi enviada/);
  assert.equal(h.elements['buffer-compose-submit'].disabled,true);
  assert.equal(h.elements['buffer-compose-reconcile-button'].disabled,true);
});

test('storage event from another tab refreshes the blocked composer',async()=>{
  const storage=new Map();
  const first=createHarness(async()=>{throw new Error('socket closed');},storage);
  await loadChannels(first);first.elements['buffer-compose-channel'].value='0';first.elements['buffer-compose-text'].value='Olá';first.elements['buffer-compose-confirm'].checked=true;
  await first.api.submitBufferCompose();
  const otherTab=createHarness(async()=>({post:{id:'new-post',text:'novo',dueAt:null}}),storage);
  assert.equal(otherTab.elements['buffer-compose-submit'].disabled,true);
  otherTab.elements['buffer-compose-channel'].value='0';otherTab.elements['buffer-compose-text'].value='Nova tentativa';otherTab.elements['buffer-compose-confirm'].checked=true;
  assert.equal(otherTab.elements['buffer-compose-confirm'].checked,true);
  storage.delete('warka-buffer-uncertain-intent-v1');
  otherTab.storageListeners[0]({key:'warka-buffer-uncertain-intent-v1',newValue:null});
  assert.equal(otherTab.elements['buffer-compose-confirm'].checked,false);
  assert.equal(otherTab.elements['buffer-compose-reconcile'].hidden,true);
  assert.equal(otherTab.elements['buffer-compose-submit'].disabled,true); // fresh form still needs channel, text and confirmation
});

test('unavailable storage on load also blocks all writes and reports the failure',async()=>{
  const h=createHarness();h.storageFaults.get=true;
  await loadChannels(h);
  const result=await h.api.submitBufferCompose();
  assert.equal(result.error,'storage unavailable');
  assert.match(h.elements['buffer-compose-status'].textContent,/armazenamento de segurança/);
  assert.equal(h.calls.filter(call=>call.path==='/api/buffer/posts').length,0);
});


test('serializes concurrent tabs with a shared ifAvailable lock and persists uncertain reservations',async()=>{
  const storage=new Map();const locks=createLockManager();let rejectPost;
  const makeRequest=async(path)=>{if(path==='/api/buffer/channels')return activeChannels;return new Promise((resolve,reject)=>{rejectPost=reject;});};
  const first=createHarness(makeRequest,storage,locks);const second=createHarness(makeRequest,storage,locks);
  await loadChannels(first);await loadChannels(second);
  for(const h of [first,second]){h.elements['buffer-compose-channel'].value='0';h.elements['buffer-compose-text'].value='Concorrência';h.elements['buffer-compose-confirm'].checked=true;}
  const firstPending=first.api.submitBufferCompose();
  await new Promise(resolve=>setImmediate(resolve));
  assert.ok(first.calls.some(call=>call.path==='/api/buffer/posts'));
  assert.ok(JSON.parse(storage.get('warka-buffer-uncertain-intent-v1')).intentId);
  second.storageListeners[0]({key:'warka-buffer-uncertain-intent-v1',newValue:storage.get('warka-buffer-uncertain-intent-v1')});
  second.elements['buffer-compose-reconcile-confirm'].checked=true;
  const competingReconcile=await second.api.bufferComposeReconcileIntent();
  assert.equal(competingReconcile.error,'lock unavailable');
  assert.ok(storage.has('warka-buffer-uncertain-intent-v1'));
  const competing=await second.api.submitBufferCompose();
  assert.equal(competing.error,'lock unavailable');
  assert.equal(second.calls.filter(call=>call.path==='/api/buffer/posts').length,0);
  rejectPost(new Error('socket closed'));
  const firstResult=await firstPending;
  assert.equal(firstResult.uncertain,true);
  assert.ok(storage.has('warka-buffer-uncertain-intent-v1'));
  const later=await second.api.submitBufferCompose();
  assert.equal(later.error,'reconciliation required');
  assert.equal(second.calls.filter(call=>call.path==='/api/buffer/posts').length,0);
});

test('does not report an operation rejection as a lock acquisition failure or drop a pending intent',async()=>{
  const key='warka-buffer-uncertain-intent-v1';
  const intent={intentId:'pending-operation-error',channel:'Canal',service:'twitter',attemptedAt:'2026-12-10T10:00:00.000Z',scheduledAt:null,mode:'addToQueue'};
  const storage=new Map([[key,JSON.stringify(intent)]]);
  const h=createHarness(undefined,storage);
  await new Promise(resolve=>setImmediate(resolve));
  const result=await h.api.bufferComposeRunWithLock(()=>Promise.reject(new Error('operation failed')));
  assert.equal(result.error,'operation failed');
  assert.match(h.elements['buffer-compose-status'].textContent,/operação falhou inesperadamente/);
  assert.match(h.elements['buffer-compose-status'].textContent,/bloqueio de segurança foi mantido/);
  assert.doesNotMatch(h.elements['buffer-compose-status'].textContent,/obter o bloqueio/);
  assert.equal(storage.has(key),true);
});

