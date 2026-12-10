function bufferComposeOnFormChange(event){
  if(['buffer-compose-channel','buffer-compose-media'].includes(event?.target?.id))bufferComposeClearMedia();
  if(event?.target?.id==='buffer-compose-confirm'){
    bufferComposeObserveConfirmation(event);
  }else{
    const confirmation=bufferComposeElement('buffer-compose-confirm');if(confirmation)confirmation.checked=false;
    bufferComposeConfirmedGeneration=null;
  }
  const delivery=bufferComposeElement('buffer-compose-scheduling');
  const note=bufferComposeElement('buffer-compose-delivery-note');
  if(delivery&&note){
    const channel=bufferComposeSelectedChannel();
    const instagram=channel?.service?.toLowerCase()==='instagram';
    const personal=instagram&&channel?.type?.toLowerCase()==='profile';
    if(delivery.value==='notification'){
      note.textContent=instagram?'O Buffer enviará um lembrete ao dispositivo conectado para você concluir a publicação.':'Lembretes não estão disponíveis para este canal neste fluxo.';
    }else note.textContent=personal?'Para conta pessoal do Instagram, selecione Notificação manual e use um dispositivo conectado ao Buffer.':'O Buffer tentará publicar automaticamente no horário escolhido.';
  }
  bufferComposeUpdateControls();
}
function initBufferCompose(){
  const confirmation=bufferComposeElement('buffer-compose-confirm');if(confirmation)confirmation.checked=false;
  bufferComposeConfirmedGeneration=null;
  const timezone=bufferComposeElement('buffer-compose-timezone');if(timezone)timezone.textContent=`Data e hora serão interpretadas no fuso local deste dispositivo: ${bufferComposeTimezoneLabel()}. O envio à API usa UTC.`;
  const load=bufferComposeElement('buffer-compose-load-channels');if(load)load.addEventListener('click',loadBufferChannels);
  const submit=bufferComposeElement('buffer-compose-submit');if(submit)submit.addEventListener('click',submitBufferCompose);
  const upload=bufferComposeElement('buffer-compose-media-upload');if(upload)upload.addEventListener('click',uploadBufferComposeMedia);
  const reconcile=bufferComposeElement('buffer-compose-reconcile-button');if(reconcile)reconcile.addEventListener('click',bufferComposeReconcileIntent);
  const reconcileConfirm=bufferComposeElement('buffer-compose-reconcile-confirm');if(reconcileConfirm){reconcileConfirm.addEventListener('input',bufferComposeUpdateControls);reconcileConfirm.addEventListener('change',bufferComposeUpdateControls);}
  for(const id of ['buffer-compose-channel','buffer-compose-media','buffer-compose-text','buffer-compose-mode','buffer-compose-scheduling','buffer-compose-datetime','buffer-compose-confirm']){
    const field=bufferComposeElement(id);if(field){field.addEventListener('input',bufferComposeOnFormChange);field.addEventListener('change',bufferComposeOnFormChange);}
  }
  const originalState=typeof setBufferState==='function'?setBufferState:null;
  if(originalState){setBufferState=function(...args){
    const nextState=args[0];
    if(nextState!=='connected'&&nextState!=='loading'){
      bufferComposeChannels=[];bufferComposeChannelsLoaded=false;bufferComposeRenderChannels([]);
      const confirmation=bufferComposeElement('buffer-compose-confirm');if(confirmation)confirmation.checked=false;
      bufferComposeSetStatus('Conecte o Buffer e carregue os canais antes de criar ou agendar.');
    }
    const result=originalState.apply(this,args);bufferComposeUpdateControls();return result;
  };}
  const originalControls=typeof updateBufferControls==='function'?updateBufferControls:null;
  if(originalControls){updateBufferControls=function(...args){const result=originalControls.apply(this,args);bufferComposeUpdateControls();return result;};}
  bufferComposeInitStorageSync();
  bufferComposeUpdateControls();
  if(!bufferComposeInitialIntent.ok)bufferComposeSetStatus(`${bufferComposeInitialIntent.error} Novos envios estão bloqueados por segurança; registre inválido exige conferência manual confirmada.`);
  else if(bufferComposeBlockedIntent)bufferComposeSetStatus('Há uma tentativa Buffer com resultado incerto. Confira manualmente e confirme a reconciliação antes de liberar somente novos envios.');
  else if(!bufferComposeIsConnected())bufferComposeSetStatus('Conecte o Buffer para carregar canais.');
}
initBufferCompose();
