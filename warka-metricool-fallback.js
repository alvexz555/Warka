// Local-only Metricool fallback helper. This does not query providers or create Buffer writes.
(function(){
  const MESSAGES={
    published:'Metricool informou/publicou com sucesso. Não prepare um fallback; confira o post no Metricool e não duplique.',
    timeout:'Timeout é resultado incerto, não prova de falha. Confira posts e status no Metricool antes de decidir; nenhum rascunho foi transferido.',
    network_error:'Erro de rede é resultado incerto, não prova de falha. Confira posts e status no Metricool antes de decidir; nenhum rascunho foi transferido.',
    uncertain:'Resultado incerto. Concilie no Metricool (publicações recentes, fila e estado da conta) antes de qualquer nova tentativa; nenhum rascunho foi transferido.',
    manual_failure:'Indicação manual, não verificada pelo servidor. Confira Metricool e Buffer para evitar duplicação; só então poderá preparar um rascunho editável, sem envio.',
    unknown:'Resultado não reconhecido; trate como incerto e reconcilie manualmente. Nenhum rascunho foi transferido.'
  };
  function classify(reportedOutcome){
    const outcome=typeof reportedOutcome==='string'?reportedOutcome:'';
    if(outcome==='published')return {status:'published',allowManualDraft:false,message:MESSAGES.published};
    if(outcome==='manual_failure')return {status:'manual_failure_unverified',allowManualDraft:true,message:MESSAGES.manual_failure};
    if(outcome==='timeout')return {status:'uncertain_timeout',allowManualDraft:false,message:MESSAGES.timeout};
    if(outcome==='network_error')return {status:'uncertain_network_error',allowManualDraft:false,message:MESSAGES.network_error};
    if(outcome==='uncertain')return {status:'uncertain',allowManualDraft:false,message:MESSAGES.uncertain};
    return {status:'uncertain',allowManualDraft:false,message:MESSAGES.unknown};
  }
  function prepareDraft({reportedOutcome,manualDuplicateCheck,caption,channel}={}){
    const decision=classify(reportedOutcome);
    if(!decision.allowManualDraft||manualDuplicateCheck!==true)return null;
    if(typeof caption!=='string'||!caption.trim()||typeof channel!=='string'||!channel.trim())return null;
    return {caption:caption.trim(),channel:channel.trim(),label:'Rascunho manual — falha não verificada pelo servidor'};
  }
  window.warkaMetricoolFallbackClassify=classify;
  window.warkaMetricoolFallbackPrepare=prepareDraft;
  function byId(id){return document.getElementById(id);}
  const EXISTING_TEXT_MESSAGE='Preparação bloqueada: o formulário Buffer já contém texto. Salve-o em outro lugar ou apague-o manualmente antes de preparar; nenhum dado foi alterado.';
  const EXISTING_MEDIA_MESSAGE='Preparação bloqueada: há mídia selecionada ou enviada no formulário Buffer. Remova-a manualmente ou conclua o fluxo dela antes; nenhum dado foi alterado.';
  function hasExistingBufferMedia(){
    const input=byId('buffer-compose-media');
    return !!input?.files?.length||(typeof bufferComposeMedia!=='undefined'&&bufferComposeMedia!==null);
  }
  function update(){
    const outcome=byId('metricool-fallback-outcome')?.value||'uncertain';
    const check=byId('metricool-fallback-duplicate-check')?.checked===true;
    const caption=byId('metricool-fallback-caption')?.value||'';
    const channel=byId('metricool-fallback-channel')?.value||'';
    const decision=classify(outcome);
    const status=byId('metricool-fallback-status');
    const button=byId('metricool-fallback-prepare');
    const existingText=byId('buffer-compose-text')?.value||'';
    if(existingText.length>0){
      if(status)status.textContent=EXISTING_TEXT_MESSAGE;
      if(button)button.disabled=true;
      return;
    }
    if(hasExistingBufferMedia()){
      if(status)status.textContent=EXISTING_MEDIA_MESSAGE;
      if(button)button.disabled=true;
      return;
    }
    if(status)status.textContent=decision.message;
    if(button)button.disabled=!prepareDraft({reportedOutcome:outcome,manualDuplicateCheck:check,caption,channel});
  }
  function init(){
    const ids=['metricool-fallback-outcome','metricool-fallback-duplicate-check','metricool-fallback-caption','metricool-fallback-channel'];
    for(const id of ids){const field=byId(id);if(field){field.addEventListener('input',update);field.addEventListener('change',update);}}
    const button=byId('metricool-fallback-prepare');
    if(button)button.addEventListener('click',()=>{
      const draft=prepareDraft({
        reportedOutcome:byId('metricool-fallback-outcome')?.value,
        manualDuplicateCheck:byId('metricool-fallback-duplicate-check')?.checked===true,
        caption:byId('metricool-fallback-caption')?.value,
        channel:byId('metricool-fallback-channel')?.value
      });
      const status=byId('metricool-fallback-status');
      const bufferText=byId('buffer-compose-text');
      if(typeof bufferText?.value==='string'&&bufferText.value.length>0){if(status)status.textContent=EXISTING_TEXT_MESSAGE;update();return;}
      if(hasExistingBufferMedia()){if(status)status.textContent=EXISTING_MEDIA_MESSAGE;update();return;}
      if(!draft){update();return;}
      if(!bufferText)return;
      // The manual channel is only a human reference; never carry a stale Buffer target forward.
      const bufferChannel=byId('buffer-compose-channel');if(bufferChannel)bufferChannel.value='';
      // Never carry over an earlier Buffer approval when changing the compose text.
      const approval=byId('buffer-compose-confirm');if(approval)approval.checked=false;
      if(typeof bufferComposeConfirmedGeneration!=='undefined')bufferComposeConfirmedGeneration=null;
      bufferText.value=draft.caption;
      if(typeof bufferComposeUpdateControls==='function')bufferComposeUpdateControls();
      const statusNode=byId('metricool-fallback-status');
      if(statusNode)statusNode.textContent=`${draft.label} para ${draft.channel}. A referência manual não seleciona canal: escolha o canal no próprio formulário Buffer e confira tudo. Nada foi enviado, nenhuma mídia foi anexada e nada foi agendado.`;
    });
    update();
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init,{once:true});else init();
})();
