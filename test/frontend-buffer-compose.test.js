import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// Parse each script separately as browsers do; concatenation can hide syntax errors.
const sources=['warka-buffer-compose.js','warka-buffer-intent.js','warka-buffer-submit-lock.js','warka-buffer-submit.js','warka-buffer-submit-ui.js'].map(name=>({name,code:readFileSync(new URL(`../${name}`,import.meta.url),'utf8')}));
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
const ids=['buffer-compose-media-wrap','buffer-compose-media','buffer-compose-media-upload','buffer-compose-media-status','buffer-compose-status','buffer-compose-load-channels','buffer-compose-channel','buffer-compose-text','buffer-compose-mode','buffer-compose-scheduling','buffer-compose-datetime','buffer-compose-datetime-wrap','buffer-compose-timezone','buffer-compose-delivery-note','buffer-compose-confirm','buffer-compose-submit','buffer-compose-reconcile','buffer-compose-reconcile-details','buffer-compose-reconcile-confirm','buffer-compose-reconcile-button'];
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
  for(const {name,code} of sources)vm.runInContext(code,context,{filename:name});
  vm.runInContext('globalThis.api={loadBufferChannels,submitBufferCompose,bufferComposeBuildPayload,bufferComposeValidateChannels,bufferComposeRenderChannels,bufferComposeReconcileIntent,bufferComposeOnStorageChange,bufferComposeRunWithLock};',context);
  return {api:context.api,elements,calls,context,timers,storage,storageFaults,storageListeners,locks};
}
async function loadChannels(h){
  const original=h.context.bufferRequest;
  h.context.bufferRequest=async(path,options)=>{if(path==='/api/buffer/channels'){h.calls.push({path,options});return activeChannels;}return original(path,options);};
  return h.api.loadBufferChannels();
}

test('clicking Carregar canais reads channels without sending posts',async()=>{
  const h=createHarness(async(path)=>{
    assert.equal(path,'/api/buffer/channels');
    return activeChannels;
  });
  const handlers=h.elements['buffer-compose-load-channels'].listeners.click;
  assert.equal(handlers?.length,1);
  await handlers[0]();
  assert.equal(h.calls.length,1);
  assert.equal(h.calls[0].path,'/api/buffer/channels');
  assert.equal(h.calls[0].options,undefined);
  assert.equal(h.elements['buffer-compose-channel'].children.length,3);
});

test('renders Buffer channel values as text and marks channels without an active device unavailable',async()=>{
  const h=createHarness();
  const result=await loadChannels(h);
  assert.equal(result.ready,1);
  const select=h.elements['buffer-compose-channel'];
  assert.equal(select.children[1].textContent,'Canal <img src=x> · twitter');
  assert.equal(select.children[1].innerHTML,undefined);
  assert.equal(select.children[2].disabled,true);
  assert.equal(h.elements['buffer-compose-submit'].disabled,true);
});

test('validates canonical channels shape rather than treating malformed results as empty',()=>{
  const h=createHarness();
  assert.equal(h.api.bufferComposeValidateChannels({channels:[{id:'x'}]}).ok,false);
  assert.deepEqual(JSON.parse(JSON.stringify(h.api.bufferComposeValidateChannels({channels:[]}))),{ok:true,channels:[]});
});

test('adds to queue only after explicit confirmation and omits dueAt',async()=>{
  let answer={post:{id:'post-9',text:'Olá',dueAt:'2030-05-02T14:30:00.000Z'}};
  const h=createHarness(async()=>answer);
  await loadChannels(h);
  h.elements['buffer-compose-channel'].value='0';
  h.elements['buffer-compose-text'].value='Olá';
  assert.equal((await h.api.submitBufferCompose()).error,'confirmation required');
  assert.equal(h.calls.filter(call=>call.path==='/api/buffer/posts').length,0);
  h.elements['buffer-compose-confirm'].checked=true;
  const result=await h.api.submitBufferCompose();
  assert.equal(result.ok,true);
  const postCall=h.calls.find(call=>call.path==='/api/buffer/posts');
  assert.ok(postCall);
  assert.equal(postCall.options.method,'POST');
  assert.deepEqual(JSON.parse(postCall.options.body),{
    organizationId:'org-7',channelId:'ch-1',text:'Olá',mode:'addToQueue',schedulingType:'automatic',confirmed:true
  });
  assert.equal(h.elements['buffer-compose-confirm'].checked,false);
});

test('converts local scheduled time to UTC and rejects past time',async()=>{
  const h=createHarness();
  await loadChannels(h);
  h.elements['buffer-compose-channel'].value='0';
  h.elements['buffer-compose-text'].value='Agendar';
  h.elements['buffer-compose-mode'].value='customScheduled';
  h.elements['buffer-compose-datetime'].value='2030-05-02T14:30';
  h.elements['buffer-compose-scheduling'].value='automatic';
  const built=h.api.bufferComposeBuildPayload(new Date('2030-05-02T14:00:00'));
  assert.equal(built.ok,true);
  assert.equal(built.payload.dueAt,new Date('2030-05-02T14:30').toISOString());
  assert.equal(built.payload.schedulingType,'automatic');
  const past=h.api.bufferComposeBuildPayload(new Date('2030-05-02T15:00:00'));
  assert.equal(past.ok,false);
  assert.match(past.error,/futuros/);
});


test('Instagram upload does not create a post and confirmation includes the selected asset',async()=>{
 const h=createHarness(async(path,options)=>{
   if(path==='/api/buffer/channels')return {channels:[{id:'ig',organizationId:'org',name:'Instagram',displayName:'Instagram',service:'instagram',type:'business',hasActiveMemberDevice:true}]};
   if(path==='/api/buffer/assets'){assert.equal(options.method,'POST');assert.equal(options.headers['Content-Type'],'application/octet-stream');return {asset:{id:'asset123',kind:'image'}};}
   if(path==='/api/buffer/posts')return {post:{id:'post1',text:'Legenda',dueAt:'2030-05-02T14:30:00.000Z'}};
   throw new Error('Unexpected call');
 });
 await h.api.loadBufferChannels();
 h.elements['buffer-compose-channel'].value='0';h.elements['buffer-compose-text'].value='Legenda';
 h.elements['buffer-compose-media'].files=[{name:'foto.jpg',size:200}];
 assert.equal(h.api.bufferComposeBuildPayload().ok,false);
 await h.elements['buffer-compose-media-upload'].listeners.click[0]();
 assert.equal(h.calls.filter(c=>c.path==='/api/buffer/posts').length,0);
 assert.equal(h.elements['buffer-compose-confirm'].checked,false);
 const built=h.api.bufferComposeBuildPayload();assert.equal(built.ok,true);assert.deepEqual(JSON.parse(JSON.stringify(built.payload.asset)),{id:'asset123',kind:'image'});
 assert.equal((await h.api.submitBufferCompose()).ok,false);
 assert.equal(h.calls.filter(c=>c.path==='/api/buffer/posts').length,0);
 h.elements['buffer-compose-confirm'].checked=true;
 assert.equal((await h.api.submitBufferCompose()).ok,true);
});
