function bufferComposeRunWithLock(operation){
  if(typeof navigator==='undefined'||!navigator.locks||typeof navigator.locks.request!=='function'){
    bufferComposeSetStatus('Este navegador não oferece Web Locks. Por segurança, nenhum envio ou reconciliação foi iniciado. Use um navegador compatível.');
    return Promise.resolve({ok:false,error:'web locks unavailable'});
  }
  let operationStarted=false;
  let request;
  try{
    request=navigator.locks.request(BUFFER_COMPOSE_LOCK_NAME,{mode:'exclusive',ifAvailable:true},async lock=>{
      if(!lock){bufferComposeSetStatus('Outra aba está processando uma operação do Buffer. Aguarde e confira o estado antes de tentar novamente.');return {ok:false,error:'lock unavailable'};}
      operationStarted=true;
      return operation();
    });
  }catch{
    bufferComposeSetStatus('Não foi possível obter o bloqueio compartilhado do navegador. Nenhuma nova solicitação foi iniciada.');
    return Promise.resolve({ok:false,error:'lock unavailable'});
  }
  return Promise.resolve(request).catch(()=>{
    if(operationStarted){
      if(bufferComposeBlockedIntent){
        try{bufferComposeSetStatus('A operação falhou inesperadamente. O bloqueio de segurança foi mantido; confira manualmente no Buffer e reconcilie antes de qualquer novo envio.');}catch{}
      }else{
        try{bufferComposeSetStatus('A operação falhou inesperadamente. Nenhuma nova solicitação foi iniciada. Confira o estado antes de continuar.');}catch{}
      }
      return {ok:false,error:'operation failed'};
    }
    bufferComposeSetStatus('Não foi possível obter o bloqueio compartilhado do navegador. Nenhuma nova solicitação foi iniciada.');
    return {ok:false,error:'lock unavailable'};
  });
}
function bufferComposeReconcileIntent(){
  const checkbox=bufferComposeElement('buffer-compose-reconcile-confirm');
  if(bufferComposeSubmitting)return Promise.resolve({ok:false,error:'request in progress'});
  if(!bufferComposeBlockedIntent)return Promise.resolve({ok:false,error:'No pending reconciliation'});
  if(!checkbox?.checked){bufferComposeSetStatus('Marque a confirmação somente depois de verificar manualmente a tentativa no Buffer.');return Promise.resolve({ok:false,error:'reconciliation confirmation required'});}
  checkbox.checked=false;
  bufferComposeSubmitting=true;bufferComposeRenderReconciliation();bufferComposeUpdateControls();
  return Promise.resolve(bufferComposeGenerationInitPromise).then(()=>bufferComposeRunWithLock(()=>{
    const current=bufferComposeReadUncertainIntent();
    if(!current.ok&&!current.invalid){
      bufferComposeBlockedIntent={storageError:true};bufferComposeRenderReconciliation();bufferComposeUpdateControls();
      bufferComposeSetStatus(`${current.error} O bloqueio foi mantido; nada foi enviado.`);return {ok:false,error:'storage unavailable'};
    }
    if(current.ok&&current.intent&&current.intent.intentId!==bufferComposeBlockedIntent?.intentId){
      bufferComposeBlockedIntent=current.intent;bufferComposeRenderReconciliation();bufferComposeUpdateControls();
      bufferComposeSetStatus('Há outra tentativa pendente em outra aba. Confira-a no Buffer antes de confirmar.');return {ok:false,error:'another intent pending'};
    }
    try{
      // Keep a durable, explicit resolution marker instead of deleting the only record.
      // This makes a failed verification recoverable after reload and never publishes.
      const resolution={version:1,state:'reconciled',resolutionId:bufferComposeNewIntentId(),reconciledAt:new Date().toISOString()};
      localStorage.setItem(BUFFER_UNCERTAIN_INTENT_KEY,JSON.stringify(resolution));
      const verified=bufferComposeReadUncertainIntent();
      if(!verified.ok||!verified.resolved||verified.resolutionId!==resolution.resolutionId){
        bufferComposeBlockedIntent=verified.ok&&verified.intent?verified.intent:current.invalid?{invalidRecord:true}:bufferComposeBlockedIntent||{storageError:true};
        bufferComposeRenderReconciliation();bufferComposeUpdateControls();bufferComposeSetStatus('Não foi possível verificar a recuperação. O registro durável foi preservado; nada foi enviado.');return {ok:false,error:'storage verification failed'};
      }
    }catch{
      bufferComposeRenderReconciliation();bufferComposeUpdateControls();bufferComposeSetStatus('Falha ao salvar a reconciliação. O bloqueio permanece e nada foi enviado.');return {ok:false,error:'storage write failed'};
    }
    bufferComposeBlockedIntent=null;if(checkbox)checkbox.checked=false;
    bufferComposeRenderReconciliation();bufferComposeUpdateControls();
    bufferComposeSetStatus(current.invalid?'Registro inválido recuperado após verificação manual. Somente novos envios foram liberados; nada foi enviado.':'Verificação manual confirmada. Somente novos envios foram liberados; a tentativa anterior não será reutilizada.');
    return {ok:true};
  })).finally(()=>{bufferComposeSubmitting=false;bufferComposeRenderReconciliation();bufferComposeUpdateControls();});
}
function bufferComposeInitStorageSync(){
  if(typeof window!=='undefined'&&typeof window.addEventListener==='function')window.addEventListener('storage',bufferComposeOnStorageChange);
  bufferComposeRenderReconciliation();
  bufferComposeGenerationInitPromise=bufferComposeRunWithLock(()=>{
    const generation=bufferComposeEnsureGenerationUnderLock();
    if(!generation.ok){if(!bufferComposeBlockedIntent)bufferComposeBlockedIntent={storageError:true};bufferComposeRenderReconciliation();bufferComposeUpdateControls();bufferComposeSetStatus(`${generation.error} Novos envios permanecem bloqueados por segurança.`);return generation;}
    return generation;
  });
}
function bufferComposeNewIntentId(){
  if(typeof crypto!=='undefined'&&typeof crypto.randomUUID==='function')return crypto.randomUUID();
  bufferComposeIntentSequence++;
  return `${Date.now().toString(36)}-${bufferComposeIntentSequence.toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}
