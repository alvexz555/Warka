import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source=readFileSync(new URL('../warka-metricool-fallback.js',import.meta.url),'utf8');
class Element{
  constructor(id){this.id=id;this.value='';this.checked=false;this.disabled=false;this.textContent='';this.listeners={};}
  addEventListener(type,fn){(this.listeners[type]||=[]).push(fn);}
  fire(type='change'){for(const fn of this.listeners[type]||[])fn({target:this});}
}
function harness(){
  const ids=['metricool-fallback-outcome','metricool-fallback-duplicate-check','metricool-fallback-caption','metricool-fallback-channel','metricool-fallback-prepare','metricool-fallback-status','buffer-compose-text','buffer-compose-confirm','buffer-compose-channel','buffer-compose-media'];
  const elements=Object.fromEntries(ids.map(id=>[id,new Element(id)]));
  elements['metricool-fallback-outcome'].value='uncertain';
  elements['buffer-compose-media'].files=[];
  let networkCalls=0,submitCalls=0,controlUpdates=0;
  const document={readyState:'complete',getElementById:id=>elements[id]||null};
  const window={};
  const context=vm.createContext({document,window,bufferComposeConfirmedGeneration:7,bufferComposeUpdateControls(){controlUpdates++;},fetch(){networkCalls++;},bufferRequest(){networkCalls++;},submitBufferCompose(){submitCalls++;}});
  vm.runInContext(source,context);
  return {elements,window,context,counts:()=>({networkCalls,submitCalls,controlUpdates}),get generation(){return context.bufferComposeConfirmedGeneration;}};
}

test('timeouts, network errors, and successful Metricool outcomes never prepare or send a fallback',()=>{
  for(const outcome of ['timeout','network_error','published']){
    const h=harness();
    h.elements['metricool-fallback-outcome'].value=outcome;
    h.elements['metricool-fallback-duplicate-check'].checked=true;
    h.elements['metricool-fallback-caption'].value='Legenda que não deve ser transferida';
    h.elements['metricool-fallback-channel'].value='Instagram A.RISE';
    h.elements['metricool-fallback-outcome'].fire();
    assert.equal(h.elements['metricool-fallback-prepare'].disabled,true,outcome);
    h.elements['metricool-fallback-prepare'].fire('click');
    assert.equal(h.elements['buffer-compose-text'].value,'',outcome);
    assert.deepEqual(h.counts(),{networkCalls:0,submitCalls:0,controlUpdates:0},outcome);
  }
});

test('manual indication alone is insufficient; explicit manual duplicate check and complete data are required',()=>{
  const h=harness();
  const outcome=h.elements['metricool-fallback-outcome'];outcome.value='manual_failure';outcome.fire();
  h.elements['metricool-fallback-caption'].value='  Texto editável  ';
  h.elements['metricool-fallback-channel'].value='  Instagram A.RISE  ';
  h.elements['metricool-fallback-caption'].fire('input');
  assert.equal(h.elements['metricool-fallback-prepare'].disabled,true);
  h.elements['metricool-fallback-duplicate-check'].checked=true;
  h.elements['metricool-fallback-duplicate-check'].fire();
  assert.equal(h.elements['metricool-fallback-prepare'].disabled,false);
  h.elements['metricool-fallback-prepare'].fire('click');
  assert.equal(h.elements['buffer-compose-text'].value,'Texto editável');
  assert.equal(h.elements['buffer-compose-confirm'].checked,false);
  assert.equal(h.generation,null);
  assert.match(h.elements['metricool-fallback-status'].textContent,/não verificada pelo servidor/i);
  assert.match(h.elements['metricool-fallback-status'].textContent,/nada foi enviado/i);
  assert.deepEqual(h.counts(),{networkCalls:0,submitCalls:0,controlUpdates:1});
});

test('unverified manual-failure path refuses missing text/channel and unknown outcomes remain uncertain',()=>{
  const h=harness();
  const classify=h.window.warkaMetricoolFallbackClassify;
  const prepare=h.window.warkaMetricoolFallbackPrepare;
  assert.equal(classify('unexpected').status,'uncertain');
  assert.equal(prepare({reportedOutcome:'unexpected',manualDuplicateCheck:true,caption:'x',channel:'y'}),null);
  assert.equal(prepare({reportedOutcome:'manual_failure',manualDuplicateCheck:true,caption:' ',channel:'y'}),null);
  assert.equal(prepare({reportedOutcome:'manual_failure',manualDuplicateCheck:true,caption:'x',channel:''}),null);
  assert.equal(prepare({reportedOutcome:'manual_failure',manualDuplicateCheck:false,caption:'x',channel:'y'}),null);
  assert.match(classify('timeout').message,/não prova de falha/i);
});


test('existing Buffer draft blocks preparation without changing any form data',()=>{
  const h=harness();
  const existing='Rascunho importante já escrito';
  h.elements['buffer-compose-text'].value=existing;
  h.elements['buffer-compose-channel'].value='1';
  h.elements['buffer-compose-confirm'].checked=true;
  h.elements['metricool-fallback-outcome'].value='manual_failure';
  h.elements['metricool-fallback-duplicate-check'].checked=true;
  h.elements['metricool-fallback-caption'].value='Texto fallback';
  h.elements['metricool-fallback-channel'].value='Instagram A.RISE';
  h.elements['metricool-fallback-caption'].fire('input');
  assert.equal(h.elements['metricool-fallback-prepare'].disabled,true);
  assert.equal(h.elements['metricool-fallback-status'].textContent,'Preparação bloqueada: o formulário Buffer já contém texto. Salve-o em outro lugar ou apague-o manualmente antes de preparar; nenhum dado foi alterado.');
  h.elements['metricool-fallback-prepare'].fire('click');
  assert.equal(h.elements['buffer-compose-text'].value,existing);
  assert.equal(h.elements['buffer-compose-channel'].value,'1');
  assert.equal(h.elements['buffer-compose-confirm'].checked,true);
  assert.deepEqual(h.counts(),{networkCalls:0,submitCalls:0,controlUpdates:0});
});

test('manual channel reference never carries the old Buffer channel or approval forward',()=>{
  const h=harness();
  h.elements['buffer-compose-channel'].value='1';
  h.elements['buffer-compose-confirm'].checked=true;
  h.elements['metricool-fallback-outcome'].value='manual_failure';
  h.elements['metricool-fallback-duplicate-check'].checked=true;
  h.elements['metricool-fallback-caption'].value='Texto novo para revisar';
  h.elements['metricool-fallback-channel'].value='Instagram A.RISE';
  h.elements['metricool-fallback-caption'].fire('input');
  h.elements['metricool-fallback-prepare'].fire('click');
  assert.equal(h.elements['buffer-compose-text'].value,'Texto novo para revisar');
  assert.equal(h.elements['buffer-compose-channel'].value,'');
  assert.equal(h.elements['buffer-compose-confirm'].checked,false);
  assert.equal(h.generation,null);
  assert.equal(h.elements['metricool-fallback-status'].textContent,'Rascunho manual — falha não verificada pelo servidor para Instagram A.RISE. A referência manual não seleciona canal: escolha o canal no próprio formulário Buffer e confira tudo. Nada foi enviado, nenhuma mídia foi anexada e nada foi agendado.');
  assert.deepEqual(h.counts(),{networkCalls:0,submitCalls:0,controlUpdates:1});
});

test('existing selected or uploaded media blocks preparation and stays intact',()=>{
  const h=harness();
  const selectedFile={name:'campanha.jpg',size:1024};
  const uploadedAsset={id:'asset-id',kind:'image',channelId:'old-channel',organizationId:'org-id',file:selectedFile};
  h.elements['buffer-compose-media'].files=[selectedFile];
  h.context.bufferComposeMedia=uploadedAsset;
  h.elements['buffer-compose-channel'].value='1';
  h.elements['buffer-compose-confirm'].checked=true;
  h.elements['metricool-fallback-outcome'].value='manual_failure';
  h.elements['metricool-fallback-duplicate-check'].checked=true;
  h.elements['metricool-fallback-caption'].value='Legenda sem reaproveitar mídia';
  h.elements['metricool-fallback-channel'].value='Instagram A.RISE';
  h.elements['metricool-fallback-caption'].fire('input');
  assert.equal(h.elements['metricool-fallback-prepare'].disabled,true);
  assert.equal(h.elements['metricool-fallback-status'].textContent,'Preparação bloqueada: há mídia selecionada ou enviada no formulário Buffer. Remova-a manualmente ou conclua o fluxo dela antes; nenhum dado foi alterado.');
  h.elements['metricool-fallback-prepare'].fire('click');
  assert.equal(h.elements['buffer-compose-text'].value,'');
  assert.equal(h.elements['buffer-compose-channel'].value,'1');
  assert.equal(h.elements['buffer-compose-confirm'].checked,true);
  assert.deepEqual(h.elements['buffer-compose-media'].files,[selectedFile]);
  assert.equal(h.context.bufferComposeMedia,uploadedAsset);
  assert.deepEqual(h.counts(),{networkCalls:0,submitCalls:0,controlUpdates:0});
});
