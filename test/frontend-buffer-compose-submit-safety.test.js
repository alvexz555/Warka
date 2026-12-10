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
function createHarness(request=async()=>({post:{id:'post-9',text:'texto',dueAt:'2030-05-02T14:30:00.000Z'}}),storage=new Map(),locks=createLockManager(),restoredConfirmation=false){
  const elements=Object.fromEntries(ids.map(id=>[id,new FakeElement(id)]));
  if(restoredConfirmation)elements['buffer-compose-confirm']._checked=true;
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

test('requires a fresh trusted checkbox action and sends confirmation only for that submit',async()=>{
  const h=createHarness(undefined,undefined,undefined,true);
  assert.equal(h.elements['buffer-compose-confirm'].checked,false,'a browser-restored checkbox must be cleared at initialization');
  await loadChannels(h);
  h.elements['buffer-compose-channel'].value='0';
  h.elements['buffer-compose-text'].value='Olá';
  const checkbox=h.elements['buffer-compose-confirm'];
  checkbox._checked=true;
  h.context.bufferComposeObserveConfirmation({target:checkbox,isTrusted:false});
  assert.equal(checkbox.checked,false,'synthetic confirmation must be ignored');
  const rejected=await h.api.submitBufferCompose();
  assert.equal(rejected.error,'confirmation required');
  assert.equal(h.calls.filter(call=>call.path==='/api/buffer/posts').length,0);
  checkbox.checked=true;
  const accepted=await h.api.submitBufferCompose();
  assert.equal(accepted.ok,true);
  const post=h.calls.find(call=>call.path==='/api/buffer/posts');
  assert.equal(JSON.parse(post.options.body).confirmed,true);
});

test('shows uncertain connection failures without asking the user to retry',async()=>{
  const h=createHarness(async()=>{throw new Error('socket closed');});
  await loadChannels(h);
  h.elements['buffer-compose-channel'].value='0';
  h.elements['buffer-compose-text'].value='Olá';
  h.elements['buffer-compose-confirm'].checked=true;
  const result=await h.api.submitBufferCompose();
  assert.equal(result.uncertain,true);
  assert.match(h.elements['buffer-compose-status'].textContent,/resultado da solicitação é incerto/);
  assert.match(h.elements['buffer-compose-status'].textContent,/não reenvie/);
  assert.doesNotMatch(h.elements['buffer-compose-status'].textContent,/tente novamente/);
});


test('tracks the existing Buffer state and invalidates channels after disconnect',async()=>{
  const h=createHarness();
  await loadChannels(h);
  assert.equal(h.elements['buffer-compose-submit'].disabled,true);
  h.context.setBufferState('disconnected');
  assert.equal(h.elements['buffer-compose-load-channels'].disabled,true);
  assert.equal(h.elements['buffer-compose-channel'].children.length,1);
  assert.equal((await h.api.loadBufferChannels()).ok,false);
  assert.equal(h.calls.length,1);
  h.context.setBufferState('connected');
  assert.equal(h.elements['buffer-compose-load-channels'].disabled,false);
  assert.equal(h.elements['buffer-compose-submit'].disabled,true);
});

test('timeout is surfaced as an uncertain result and never suggests resending',async()=>{
  const h=createHarness();
  await loadChannels(h);
  h.context.bufferRequest=async(path,options)=>{
    if(path==='/api/buffer/channels')return activeChannels;
    return new Promise((resolve,reject)=>options.signal.addEventListener('abort',()=>reject(new Error('aborted'))));
  };
  h.elements['buffer-compose-channel'].value='0';
  h.elements['buffer-compose-text'].value='Olá';
  h.elements['buffer-compose-confirm'].checked=true;
  const pending=h.api.submitBufferCompose();
  await new Promise(resolve=>setImmediate(resolve));
  h.timers.at(-1)();
  const result=await pending;
  assert.equal(result.error,'timeout');
  assert.match(h.elements['buffer-compose-status'].textContent,/tempo de espera terminou/);
  assert.match(h.elements['buffer-compose-status'].textContent,/não reenvie/);
  assert.doesNotMatch(h.elements['buffer-compose-status'].textContent,/tente novamente/);
});


test('HTTP 502 is treated as an indeterminate write, not a safe rejection',async()=>{
  const h=createHarness(async()=>{const e=new Error('write_result_indeterminate');e.status=502;throw e;});
  await loadChannels(h);
  h.elements['buffer-compose-channel'].value='0';
  h.elements['buffer-compose-text'].value='Olá';
  h.elements['buffer-compose-confirm'].checked=true;
  const result=await h.api.submitBufferCompose();
  assert.equal(result.uncertain,true);
  assert.match(h.elements['buffer-compose-status'].textContent,/não reenvie/);
});

test('HTTP 408 preserves the intent and blocks a second POST pending reconciliation',async()=>{
  const storage=new Map();
  const h=createHarness(async()=>{const e=new Error('request timeout');e.status=408;throw e;},storage);
  await loadChannels(h);
  h.elements['buffer-compose-channel'].value='0';h.elements['buffer-compose-text'].value='Olá';h.elements['buffer-compose-confirm'].checked=true;
  const result=await h.api.submitBufferCompose();
  assert.equal(result.uncertain,true);
  assert.ok(JSON.parse(storage.get('warka-buffer-uncertain-intent-v1')).intentId);
  h.elements['buffer-compose-confirm'].checked=true;
  const next=await h.api.submitBufferCompose();
  assert.equal(next.error,'reconciliation required');
  assert.equal(h.calls.filter(call=>call.path==='/api/buffer/posts').length,1);
});

test('keeps the uncertain intent if local formatting fails after a valid response',async()=>{
  const storage=new Map();
  const h=createHarness(async()=>({post:{id:'post-11',text:'Olá',dueAt:'2030-05-02T14:30:00.000Z'}}),storage);
  await loadChannels(h);
  h.elements['buffer-compose-channel'].value='0';h.elements['buffer-compose-text'].value='Olá';h.elements['buffer-compose-confirm'].checked=true;
  h.context.Intl={DateTimeFormat:function(_locale,options){return {format(date){if(options?.dateStyle&&date.getUTCFullYear()>2027)throw new Error('format failed');return 'horário local';},resolvedOptions(){return {timeZone:'UTC'};}};}};
  const result=await h.api.submitBufferCompose();
  assert.equal(result.uncertain,true);
  assert.equal(storage.has('warka-buffer-uncertain-intent-v1'),true);
  assert.equal(h.elements['buffer-compose-reconcile'].hidden,false);
  assert.match(h.elements['buffer-compose-status'].textContent,/resultado da solicitação é incerto/);
  assert.equal(h.elements['buffer-compose-confirm'].checked,false);
});

test('queue accepts a successful post without an assigned time',async()=>{
  const h=createHarness(async()=>({post:{id:'post-10',text:'Olá',dueAt:null}}));
  await loadChannels(h);
  h.elements['buffer-compose-channel'].value='0';
  h.elements['buffer-compose-text'].value='Olá';
  h.elements['buffer-compose-confirm'].checked=true;
  const result=await h.api.submitBufferCompose();
  assert.equal(result.ok,true);
  assert.match(h.elements['buffer-compose-status'].textContent,/horário ainda não definido/);
});

