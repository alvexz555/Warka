const BUFFER_UNCERTAIN_INTENT_KEY='warka-buffer-uncertain-intent-v1';
const BUFFER_COMPOSE_GENERATION_KEY='warka-buffer-submit-generation-v1';
const BUFFER_COMPOSE_LOCK_NAME='warka-buffer-compose-submit-v1';
let bufferComposeIntentSequence=0;
let bufferComposeConfirmedGeneration=null;
let bufferComposeGenerationInitPromise=Promise.resolve({ok:true});
function bufferComposeReadGeneration(){
  let raw;
  try{raw=localStorage.getItem(BUFFER_COMPOSE_GENERATION_KEY);}catch{return {ok:false,error:'Não foi possível ler a geração de segurança do navegador.'};}
  if(raw===null)return {ok:false,missing:true,error:'A geração de segurança ainda não foi inicializada.'};
  let value;
  try{value=JSON.parse(raw);}catch{return {ok:false,invalid:true,error:'A geração de segurança está inválida.'};}
  if(!value||typeof value!=='object'||Array.isArray(value)||value.version!==1||typeof value.nonce!=='string'||value.nonce.length<16||value.nonce.length>200)return {ok:false,invalid:true,error:'A geração de segurança está inválida.'};
  return {ok:true,nonce:value.nonce};
}
function bufferComposeWriteGeneration(nonce){
  try{
    localStorage.setItem(BUFFER_COMPOSE_GENERATION_KEY,JSON.stringify({version:1,nonce}));
    const verified=bufferComposeReadGeneration();
    return verified.ok&&verified.nonce===nonce?{ok:true,nonce}:{ok:false,error:verified.error||'Não foi possível confirmar a geração de segurança.'};
  }catch{return {ok:false,error:'Não foi possível salvar a geração de segurança.'};}
}
function bufferComposeEnsureGenerationUnderLock(){
  const current=bufferComposeReadGeneration();
  if(current.ok)return current;
  if(!current.missing)return current;
  return bufferComposeWriteGeneration(bufferComposeNewIntentId());
}
function bufferComposeReadUncertainIntent(){
  let raw;
  try{raw=localStorage.getItem(BUFFER_UNCERTAIN_INTENT_KEY);}catch{return {ok:false,error:'Não foi possível ler o armazenamento de segurança do navegador.'};}
  if(raw===null)return {ok:true,intent:null};
  let value;
  try{value=JSON.parse(raw);}catch{return {ok:false,invalid:true,error:'O registro de segurança está inválido.'};}
  if(value&&typeof value==='object'&&!Array.isArray(value)&&value.version===1&&value.state==='reconciled'&&typeof value.resolutionId==='string'&&value.resolutionId.length>=16&&typeof value.reconciledAt==='string'&&Number.isFinite(Date.parse(value.reconciledAt)))return {ok:true,intent:null,resolved:true,resolutionId:value.resolutionId};
  const validIntent=value&&typeof value==='object'&&!Array.isArray(value)&&typeof value.intentId==='string'&&!!value.intentId&&typeof value.channel==='string'&&typeof value.service==='string'&&typeof value.attemptedAt==='string'&&Number.isFinite(Date.parse(value.attemptedAt))&&['addToQueue','customScheduled'].includes(value.mode)&&(value.scheduledAt===null||typeof value.scheduledAt==='string'&&Number.isFinite(Date.parse(value.scheduledAt)))&&(value.mode!=='customScheduled'||typeof value.scheduledAt==='string');
  if(!validIntent)return {ok:false,invalid:true,error:'O registro de segurança está inválido.'};
  return {ok:true,intent:value};
}
const bufferComposeInitialIntent=bufferComposeReadUncertainIntent();
let bufferComposeBlockedIntent=bufferComposeInitialIntent.ok?bufferComposeInitialIntent.intent:bufferComposeInitialIntent.invalid?{invalidRecord:true}:{storageError:true};
function bufferComposeStoreUncertainIntent(intent){
  try{
    localStorage.setItem(BUFFER_UNCERTAIN_INTENT_KEY,JSON.stringify(intent));
    bufferComposeBlockedIntent=intent;
    bufferComposeUpdateControls();
    return true;
  }catch{
    bufferComposeBlockedIntent={...intent,storageError:true};
    bufferComposeUpdateControls();
    return false;
  }
}
function bufferComposeClearIntent(intentId){
  const previousBlocked=bufferComposeBlockedIntent;
  let current=null;
  let removed=false;
  try{
    const raw=localStorage.getItem(BUFFER_UNCERTAIN_INTENT_KEY);
    current=raw===null?null:JSON.parse(raw);
    if(current&&current.intentId!==intentId)return false;
    if(current){localStorage.removeItem(BUFFER_UNCERTAIN_INTENT_KEY);removed=true;}
    if(bufferComposeBlockedIntent?.intentId===intentId||!intentId)bufferComposeBlockedIntent=null;
    bufferComposeUpdateControls();
    return true;
  }catch{
    const restore=previousBlocked?.intentId===intentId?previousBlocked:current?.intentId===intentId?current:null;
    if(restore){
      bufferComposeBlockedIntent=restore;
      if(removed){try{localStorage.setItem(BUFFER_UNCERTAIN_INTENT_KEY,JSON.stringify(restore));}catch{bufferComposeBlockedIntent={...restore,storageError:true};}}
    }else if(bufferComposeBlockedIntent)bufferComposeBlockedIntent={...bufferComposeBlockedIntent,storageError:true};
    try{bufferComposeUpdateControls();}catch{}
    return false;
  }
}
function bufferComposeRenderReconciliation(){
  const panel=bufferComposeElement('buffer-compose-reconcile');
  const details=bufferComposeElement('buffer-compose-reconcile-details');
  const checkbox=bufferComposeElement('buffer-compose-reconcile-confirm');
  const button=bufferComposeElement('buffer-compose-reconcile-button');
  const blocked=!!bufferComposeBlockedIntent;
  if(panel)panel.hidden=!blocked;
  if(details&&blocked){
    const intent=bufferComposeBlockedIntent;
    if(intent.storageError)details.textContent='O armazenamento de segurança está inacessível. Nenhum novo envio será permitido; confira manualmente o Buffer e confirme somente quando o armazenamento voltar a funcionar.';
    else if(intent.invalidRecord)details.textContent='O registro local de segurança está inválido e não identifica a tentativa. Confira manualmente o histórico do canal no Buffer; após confirmar, a recuperação removerá somente esse registro inválido e nunca enviará uma publicação.';
    else{
      const parts=['Confira manualmente no Buffer.'];
      if(typeof intent.channel==='string'&&intent.channel)parts.push(`Canal: ${intent.channel}${intent.service?` (${intent.service})`:''}.`);
      if(typeof intent.attemptedAt==='string'&&Number.isFinite(Date.parse(intent.attemptedAt)))parts.push(`Tentativa: ${new Intl.DateTimeFormat('pt-BR',{dateStyle:'short',timeStyle:'short'}).format(new Date(intent.attemptedAt))}.`);
      if(typeof intent.scheduledAt==='string'&&Number.isFinite(Date.parse(intent.scheduledAt)))parts.push(`Horário previsto: ${new Intl.DateTimeFormat('pt-BR',{dateStyle:'short',timeStyle:'short'}).format(new Date(intent.scheduledAt))}.`);
      parts.push('Esta confirmação não enviará nem recriará nada.');
      details.textContent=parts.join(' ');
    }
  }
  if(button)button.disabled=!blocked||!checkbox?.checked||bufferComposeSubmitting;
  if(checkbox)checkbox.disabled=bufferComposeSubmitting;
}
function bufferComposeRefreshIntentFromStorage(){
  const result=bufferComposeReadUncertainIntent();
  if(!result.ok){bufferComposeBlockedIntent=result.invalid?{invalidRecord:true}:{storageError:true};bufferComposeSetStatus(`${result.error} O envio permanece bloqueado por segurança.`);}
  else if(!(bufferComposeSubmitting&&bufferComposeBlockedIntent))bufferComposeBlockedIntent=result.intent;
  bufferComposeRenderReconciliation();bufferComposeUpdateControls();
}
function bufferComposeOnStorageChange(event){
  const relevant=!event||event.key===null||event.key===BUFFER_UNCERTAIN_INTENT_KEY||event.key===BUFFER_COMPOSE_GENERATION_KEY;
  if(!relevant)return;
  const confirmation=bufferComposeElement('buffer-compose-confirm');if(confirmation)confirmation.checked=false;
  bufferComposeConfirmedGeneration=null;
  if(event?.key===BUFFER_UNCERTAIN_INTENT_KEY&&bufferComposeSubmitting&&bufferComposeBlockedIntent&&event?.newValue===null){
    if(!bufferComposeStoreUncertainIntent(bufferComposeBlockedIntent))bufferComposeSetStatus('Outra aba alterou o bloqueio enquanto havia um envio em andamento e o armazenamento falhou. Não inicie novos envios.');
    return;
  }
  if(event?.key===BUFFER_UNCERTAIN_INTENT_KEY||!event||event.key===null)bufferComposeRefreshIntentFromStorage();
  else bufferComposeUpdateControls();
}
function bufferComposeObserveConfirmation(event){
  const checkbox=bufferComposeElement('buffer-compose-confirm');
  if(!checkbox?.checked){bufferComposeConfirmedGeneration=null;bufferComposeUpdateControls();return;}
  if(event?.isTrusted!==true){checkbox.checked=false;bufferComposeConfirmedGeneration=null;bufferComposeUpdateControls();return;}
  const generation=bufferComposeReadGeneration();
  if(!generation.ok){checkbox.checked=false;bufferComposeConfirmedGeneration=null;bufferComposeSetStatus(`${generation.error} A confirmação foi desmarcada; aguarde a inicialização segura e confirme novamente.`);bufferComposeUpdateControls();return;}
  bufferComposeConfirmedGeneration=generation.nonce;
  bufferComposeUpdateControls();
}
