import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source=readFileSync(new URL('../warka-buffer-compose.js',import.meta.url),'utf8')+'\n'+readFileSync(new URL('../warka-buffer-submit.js',import.meta.url),'utf8');
const activeChannels={channels:[
  {id:'ch-1',name:'Conta segura',displayName:'Canal <img src=x>',service:'instagram',type:'social',hasActiveMemberDevice:true,organizationId:'org-7'},
  {id:'ch-2',name:'Canal sem dispositivo',displayName:'Sem dispositivo',service:'facebook',type:'social',hasActiveMemberDevice:false,organizationId:'org-8'}
]};

class FakeElement{
  constructor(id=''){
    this.id=id;this.children=[];this.textContent='';this.value=id==='buffer-compose-mode'?'addToQueue':id==='buffer-compose-scheduling'?'automatic':'';
    this.disabled=false;this.checked=false;this.style={};this.listeners={};this.dataset={};
  }
  replaceChildren(...children){this.children=[...children];if(this.id==='buffer-compose-channel')this.value='';}
  appendChild(child){this.children.push(child);return child;}
  addEventListener(name,fn){(this.listeners[name]||=[]).push(fn);}
}
const ids=['buffer-compose-status','buffer-compose-load-channels','buffer-compose-channel','buffer-compose-text','buffer-compose-mode','buffer-compose-scheduling','buffer-compose-datetime','buffer-compose-datetime-wrap','buffer-compose-timezone','buffer-compose-delivery-note','buffer-compose-confirm','buffer-compose-submit'];
function createHarness(request=async()=>({post:{id:'post-9',text:'texto',dueAt:'2030-05-02T14:30:00.000Z'}})){
  const elements=Object.fromEntries(ids.map(id=>[id,new FakeElement(id)]));
  const calls=[];const timers=[];
  const document={getElementById:id=>elements[id]||null,createElement:tag=>new FakeElement(tag)};
  const context=vm.createContext({
    document,Date,Intl,Number,String,Array,Object,RegExp,JSON,Promise,Error,AbortController,
    setTimeout:fn=>{timers.push(fn);return timers.length;},clearTimeout:()=>{},
    bufferConnectionState:'connected',
    bufferRequest:async(path,options)=>{calls.push({path,options});return request(path,options);},
    setBufferState(state){context.bufferConnectionState=state;},updateBufferControls(){}
  });
  vm.runInContext(source+'\nglobalThis.api={loadBufferChannels,submitBufferCompose,bufferComposeBuildPayload,bufferComposeValidateChannels,bufferComposeRenderChannels};',context);
  return {api:context.api,elements,calls,context,timers};
}
async function loadChannels(h){
  const original=h.context.bufferRequest;
  h.context.bufferRequest=async(path,options)=>{if(path==='/api/buffer/channels'){h.calls.push({path,options});return activeChannels;}return original(path,options);};
  return h.api.loadBufferChannels();
}

test('renders Buffer channel values as text and marks channels without an active device unavailable',async()=>{
  const h=createHarness();
  const result=await loadChannels(h);
  assert.equal(result.ready,1);
  const select=h.elements['buffer-compose-channel'];
  assert.equal(select.children[1].textContent,'Canal <img src=x> · instagram');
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
    organizationId:'org-7',channelId:'ch-1',text:'Olá',mode:'addToQueue',schedulingType:'automatic'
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
  h.elements['buffer-compose-scheduling'].value='notification';
  const built=h.api.bufferComposeBuildPayload(new Date('2030-05-02T14:00:00'));
  assert.equal(built.ok,true);
  assert.equal(built.payload.dueAt,new Date('2030-05-02T14:30').toISOString());
  assert.equal(built.payload.schedulingType,'notification');
  const past=h.api.bufferComposeBuildPayload(new Date('2030-05-02T15:00:00'));
  assert.equal(past.ok,false);
  assert.match(past.error,/futuros/);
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
