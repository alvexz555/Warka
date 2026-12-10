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

test('invalid generation stays invalid and never receives an unsafe default',async()=>{
  const key='warka-buffer-submit-generation-v1';
  const storage=new Map([[key,'not-json']]);
  const h=createHarness(undefined,storage);
  await loadChannels(h);
  h.elements['buffer-compose-channel'].value='0';h.elements['buffer-compose-text'].value='Não enviar';
  const result=await h.api.submitBufferCompose();
  assert.equal(result.uncertain,true);
  assert.equal(storage.get(key),'not-json');
  assert.equal(h.calls.filter(call=>call.path==='/api/buffer/posts').length,0);
});

test('fails closed without Web Locks and sends no request',async()=>{
  const h=createHarness(undefined,new Map(),null);
  await loadChannels(h);
  h.elements['buffer-compose-channel'].value='0';h.elements['buffer-compose-text'].value='Sem lock';h.elements['buffer-compose-confirm'].checked=true;
  const result=await h.api.submitBufferCompose();
  assert.equal(result.error,'web locks unavailable');
  assert.equal(h.calls.filter(call=>call.path==='/api/buffer/posts').length,0);
  assert.match(h.elements['buffer-compose-status'].textContent,/Web Locks/);
});

test('fails closed when storage is inaccessible under the lock',async()=>{
  const h=createHarness();await loadChannels(h);
  h.elements['buffer-compose-channel'].value='0';h.elements['buffer-compose-text'].value='Storage';h.elements['buffer-compose-confirm'].checked=true;
  h.storageFaults.get=true;
  const result=await h.api.submitBufferCompose();
  assert.equal(result.error,'storage unavailable');
  assert.equal(h.calls.filter(call=>call.path==='/api/buffer/posts').length,0);
  assert.equal(h.elements['buffer-compose-reconcile'].hidden,false);
});

test('offers informed, confirmed recovery for an invalid stored record without publishing',async()=>{
  const storage=new Map([['warka-buffer-uncertain-intent-v1',JSON.stringify({intentId:'broken'})]]);
  const h=createHarness(undefined,storage);await loadChannels(h);
  assert.equal(h.elements['buffer-compose-reconcile'].hidden,false);
  assert.match(h.elements['buffer-compose-reconcile-details'].textContent,/registro local de segurança está inválido/);
  assert.equal(h.elements['buffer-compose-reconcile-button'].disabled,true);
  h.elements['buffer-compose-reconcile-confirm'].checked=true;
  await h.api.bufferComposeReconcileIntent();
  assert.equal(JSON.parse(storage.get('warka-buffer-uncertain-intent-v1')).state,'reconciled');
  assert.equal(h.calls.filter(call=>call.path==='/api/buffer/posts').length,0);
  assert.match(h.elements['buffer-compose-status'].textContent,/Registro inválido recuperado após verificação manual/);
});


test('late storage events cannot authorize a stale confirmation after another tab succeeds',async()=>{
  const storage=new Map();const locks=createLockManager();
  const first=createHarness(async()=>({post:{id:'first-post',text:'primeira',dueAt:null}}),storage,locks);
  await loadChannels(first);
  const second=createHarness(async()=>({post:{id:'must-not-send',text:'segunda',dueAt:null}}),storage,locks);
  await loadChannels(second);
  for(const h of [first,second]){h.elements['buffer-compose-channel'].value='0';h.elements['buffer-compose-text'].value='Publicação';h.elements['buffer-compose-confirm'].checked=true;}
  const firstResult=await first.api.submitBufferCompose();
  assert.equal(firstResult.ok,true);
  const oldGeneration=JSON.parse(storage.get('warka-buffer-submit-generation-v1')).nonce;
  assert.ok(oldGeneration);
  // Deliberately deliver no storage event to the second tab before its stale submit.
  const stale=await second.api.submitBufferCompose();
  assert.equal(stale.error,'confirmation stale');
  assert.equal(second.elements['buffer-compose-confirm'].checked,false);
  assert.equal(second.calls.filter(call=>call.path==='/api/buffer/posts').length,0);
  assert.equal(first.calls.filter(call=>call.path==='/api/buffer/posts').length,1);
  assert.notEqual(oldGeneration,second.api.bufferComposeConfirmedGeneration);
});

test('failed reconciliation verification retains a durable marker and never publishes',async()=>{
  const key='warka-buffer-uncertain-intent-v1';
  const intent={intentId:'pending-verification',channel:'Canal',service:'twitter',attemptedAt:'2030-05-02T14:00:00.000Z',scheduledAt:null,mode:'addToQueue'};
  const storage=new Map([[key,JSON.stringify(intent)]]);
  const h=createHarness(async()=>{throw new Error('must not publish');},storage);
  h.storageFaults.failVerifyAfterResolution=true;
  h.elements['buffer-compose-reconcile-confirm'].checked=true;
  const result=await h.api.bufferComposeReconcileIntent();
  assert.equal(result.error,'storage verification failed');
  assert.equal(JSON.parse(storage.get(key)).state,'reconciled');
  assert.equal(h.elements['buffer-compose-reconcile'].hidden,false);
  assert.equal(h.calls.filter(call=>call.path==='/api/buffer/posts').length,0);
  const reload=createHarness(async()=>{throw new Error('must not publish');},storage);
  assert.equal(reload.elements['buffer-compose-reconcile'].hidden,true);
  assert.equal(reload.calls.filter(call=>call.path==='/api/buffer/posts').length,0);
});

test('manual reconciliation remains blocked when storage cannot be read',async()=>{
  const key='warka-buffer-uncertain-intent-v1';
  const storage=new Map([[key,JSON.stringify({intentId:'pending-1',channel:'Canal',service:'twitter',attemptedAt:'2030-05-02T14:00:00.000Z',scheduledAt:null,mode:'addToQueue'})]]);
  const h=createHarness(undefined,storage);h.storageFaults.get=true;
  h.elements['buffer-compose-reconcile-confirm'].checked=true;
  const result=await h.api.bufferComposeReconcileIntent();
  assert.equal(result.error,'storage unavailable');
  assert.equal(storage.has(key),true);
  assert.equal(h.elements['buffer-compose-reconcile'].hidden,false);
  assert.equal(h.calls.filter(call=>call.path==='/api/buffer/posts').length,0);
});
