import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source=readFileSync(new URL('../warka-buffer-analytics.js',import.meta.url),'utf8');
class FakeElement{
  constructor(id=''){this.id=id;this.children=[];this.textContent='';this.value='';this.disabled=false;this.hidden=false;this.style={};this.listeners={};this.className='';}
  addEventListener(name,fn){(this.listeners[name]||=[]).push(fn);}
  appendChild(child){this.children.push(child);return child;}
  append(...children){this.children.push(...children);}
  replaceChildren(...children){this.children=[...children];if(this.id==='buffer-analytics-channel')this.value='';}
}
const ids=['buffer-analytics-note','buffer-analytics-results','buffer-analytics-updated','buffer-analytics-load-channels','buffer-analytics-channel','buffer-analytics-query'];
function harness(request){
  const elements=Object.fromEntries(ids.map(id=>[id,new FakeElement(id)]));
  const calls=[];
  const document={getElementById:id=>elements[id]||null,createElement:tag=>new FakeElement(tag)};
  const context=vm.createContext({document,URLSearchParams,Intl,Date,Number,String,Array,Object,RegExp,JSON,Promise,Error,
    bufferRequest:async(path,options)=>{calls.push({path,options});return request(path,options);}});
  vm.runInContext(source+'\nglobalThis.api={loadBufferAnalyticsChannels,loadBufferAnalytics,bufferAnalyticsValidatePayload,bufferAnalyticsRender,bufferAnalyticsErrorMessage};',context);
  return {api:context.api,elements,calls};
}
const channels={channels:[{id:'ch/1',organizationId:'org 7',name:'Conta A',displayName:'Conta preferida',service:'instagram',type:'business'}]};
const analytics={metrics:[{type:'reach',value:0,unit:'pessoas'},{type:'impressions',value:12,unit:'visualizações'}],metricsUpdatedAt:'2026-05-03T12:00:00Z',startDateTime:'2026-04-03T00:00:00Z',endDateTime:'2026-05-03T00:00:00Z'};

async function selectAndQuery(h){
  await h.api.loadBufferAnalyticsChannels();
  h.elements['buffer-analytics-channel'].value='0';
  return h.api.loadBufferAnalytics();
}

test('carrega canais identificáveis e chama explicitamente apenas analytics para o canal selecionado',async()=>{
  const h=harness(async path=>path==='/api/buffer/channels'?channels:analytics);
  await h.api.loadBufferAnalyticsChannels();
  const select=h.elements['buffer-analytics-channel'];
  assert.equal(select.children[1].textContent,'Conta preferida · instagram');
  select.value='0';
  await h.api.loadBufferAnalytics();
  assert.equal(h.calls.length,2);
  assert.equal(h.calls[0].path,'/api/buffer/channels');
  assert.equal(h.calls[1].path,'/api/buffer/analytics?organizationId=org+7&channelId=ch%2F1');
  assert.equal(h.calls.some(call=>/scheduled|posts|publish/i.test(call.path)),false);
  const results=h.elements['buffer-analytics-results'];
  assert.equal(results.children.length,1);
  assert.equal(results.children[0].children[0].children[0].textContent,'reach');
  assert.equal(results.children[0].children[0].children[1].textContent,'0 pessoas');
  assert.match(h.elements['buffer-analytics-updated'].textContent,/Período retornado:/);
});

test('distingue configuração ausente via código sanitizado sem expor segredos',async()=>{
  const h=harness(async path=>{
    if(path==='/api/buffer/channels')return channels;
    const error=new Error('private details');error.code='BUFFER_ANALYTICS_NOT_CONFIGURED';throw error;
  });
  await selectAndQuery(h);
  assert.match(h.elements['buffer-analytics-results'].children[0].textContent,/não configurado no servidor/i);
  assert.match(h.elements['buffer-analytics-results'].children[0].textContent,/não a informe aqui/i);
  assert.doesNotMatch(h.elements['buffer-analytics-results'].children[0].textContent,/private details/);
});

test('accepts the backend period envelope and sanitized not-configured code',async()=>{
  const h=harness(async path=>path==='/api/buffer/channels'?channels:{
    metrics:[{type:'engagement',value:3,unit:'interações'}],metricsUpdatedAt:null,
    period:{startDateTime:'2026-01-01T00:00:00Z',endDateTime:'2026-01-31T00:00:00Z'}
  });
  await selectAndQuery(h);
  assert.equal(h.elements['buffer-analytics-results'].children[0].children[0].children[0].textContent,'engagement');
  assert.equal(h.api.bufferAnalyticsErrorMessage(Object.assign(new Error('not_configured'),{})).includes('não configurado no servidor'),true);
  assert.equal(h.api.bufferAnalyticsErrorMessage(Object.assign(new Error('private detail'),{code:'BUFFER_ANALYTICS_NOT_CONFIGURED'})).includes('não configurado no servidor'),true);
});

test('represents an empty metric list as empty, not as fabricated metrics',()=>{
  const h=harness(async()=>({}));
  const empty={metrics:[],metricsUpdatedAt:null,startDateTime:'2026-01-01T00:00:00Z',endDateTime:'2026-01-31T00:00:00Z'};
  const result=h.api.bufferAnalyticsRender(empty);
  assert.equal(result.ok,true);
  assert.match(h.elements['buffer-analytics-results'].children[0].textContent,/Nenhuma métrica foi retornada/);
  assert.equal(h.elements['buffer-analytics-results'].children[0].children.length,0);
});

test('rejects malformed metric payload instead of presenting it as empty',()=>{
  const h=harness(async()=>({}));
  const result=h.api.bufferAnalyticsRender({metrics:[{type:'reach',value:1}],startDateTime:'2026-01-01',endDateTime:'2026-01-31',metricsUpdatedAt:null});
  assert.equal(result.ok,false);
  assert.match(h.elements['buffer-analytics-results'].children[0].textContent,/incompleta/);
});

test('refuses unidentifiable channel records and keeps the query control disabled',async()=>{
  const h=harness(async()=>({channels:[{id:'channel'}]}));
  const result=await h.api.loadBufferAnalyticsChannels();
  assert.equal(result.ok,false);
  assert.equal(h.elements['buffer-analytics-query'].disabled,true);
  assert.match(h.elements['buffer-analytics-note'].textContent,/incompleta/);
});

test('não consulta automaticamente o primeiro canal sem seleção explícita',async()=>{
  const h=harness(async path=>path==='/api/buffer/channels'?channels:analytics);
  await h.api.loadBufferAnalyticsChannels();
  assert.equal(h.elements['buffer-analytics-channel'].value,'');
  assert.equal(h.elements['buffer-analytics-query'].disabled,true);
  const result=await h.api.loadBufferAnalytics();
  assert.equal(result.ok,false);
  assert.equal(h.calls.length,1);
});
