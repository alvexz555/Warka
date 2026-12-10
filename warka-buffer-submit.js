function bufferComposeBuildPayload(now=new Date()){
  const channel=bufferComposeSelectedChannel();
  const text=bufferComposeElement('buffer-compose-text')?.value;
  const mode=bufferComposeElement('buffer-compose-mode')?.value;
  const schedulingType=bufferComposeElement('buffer-compose-scheduling')?.value;
  if(!channel)return {ok:false,error:'Selecione um canal.'};
  if(typeof text!=='string'||!text.trim())return {ok:false,error:'Escreva o texto da publicação.'};
  if(text.length>10000)return {ok:false,error:'O texto excede o limite de 10.000 caracteres.'};
  if(!['addToQueue','customScheduled'].includes(mode))return {ok:false,error:'Selecione uma forma de agendamento válida.'};
  if(!['automatic','notification'].includes(schedulingType))return {ok:false,error:'Selecione uma forma de entrega válida.'};
  const support=bufferComposeTextOnlySupport(channel);
  if(!support.supported)return {ok:false,error:`Este fluxo publica apenas texto simples; ${support.reason}.`};
  if(schedulingType==='notification'&&!channel.hasActiveMemberDevice)return {ok:false,error:'Para receber um lembrete, este canal precisa ter um dispositivo ativo no Buffer.'};
  if(!bufferComposeTextOnlyScheduleSupported(channel,schedulingType))return {ok:false,error:'O tipo de entrega selecionado não é compatível com este canal. Instagram pessoal exige lembrete manual.'};
  const payload={organizationId:channel.organizationId,channelId:channel.id,text,mode,schedulingType};
  if(channel.service.toLowerCase()==='instagram'){
    if(!bufferComposeHasMedia(channel))return {ok:false,error:'Envie uma imagem ou vídeo para o Buffer antes de confirmar.'};
    payload.asset={id:bufferComposeMedia.id,kind:bufferComposeMedia.kind};
  }
  if(mode==='customScheduled'){
    const localValue=bufferComposeElement('buffer-compose-datetime')?.value;
    if(typeof localValue!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(localValue))return {ok:false,error:'Informe uma data e horário local válidos.'};
    const dueDate=new Date(localValue);
    if(!Number.isFinite(dueDate.getTime()))return {ok:false,error:'Informe uma data e horário válidos.'};
    const [datePart,timePart]=localValue.split('T');
    const [year,month,day]=datePart.split('-').map(Number);const [hour,minute]=timePart.split(':').map(Number);
    if(dueDate.getFullYear()!==year||dueDate.getMonth()+1!==month||dueDate.getDate()!==day||dueDate.getHours()!==hour||dueDate.getMinutes()!==minute)return {ok:false,error:'A data ou horário local não existe neste fuso.'};
    if(dueDate.getTime()<=now.getTime())return {ok:false,error:'Escolha uma data e horário futuros.'};
    payload.dueAt=dueDate.toISOString();
  }
  return {ok:true,payload,channel};
}
function bufferComposeIsUncertain(error,timedOut){return timedOut||!Number.isFinite(Number(error?.status))||Number(error?.status)>=500||Number(error?.status)===409||Number(error?.status)===408;}
async function submitBufferCompose(){
  if(bufferComposeSubmitting||bufferComposeUploading)return {ok:false,error:'request already in progress'};
  bufferComposeSubmitting=true;bufferComposeUpdateControls();
  return Promise.resolve(bufferComposeGenerationInitPromise).then(()=>bufferComposeRunWithLock(async()=>{
    const stored=bufferComposeReadUncertainIntent();
    if(!stored.ok){bufferComposeBlockedIntent=stored.invalid?{invalidRecord:true}:{storageError:true};bufferComposeRenderReconciliation();bufferComposeUpdateControls();bufferComposeSetStatus(`${stored.error} Nenhum novo envio foi iniciado; confirme a verificação manual para recuperar um registro inválido.`);return {ok:false,error:stored.invalid?'invalid safety record':'storage unavailable'};}
    if(stored.intent){bufferComposeBlockedIntent=stored.intent;bufferComposeRenderReconciliation();bufferComposeUpdateControls();bufferComposeSetStatus('Há uma tentativa Buffer com resultado incerto. Confira-a manualmente no Buffer e confirme a verificação antes de liberar somente novos envios.');return {ok:false,uncertain:true,error:'reconciliation required'};}
    if(bufferComposeBlockedIntent){bufferComposeRenderReconciliation();bufferComposeUpdateControls();bufferComposeSetStatus('O bloqueio de segurança permanece ativo. Verifique manualmente o Buffer e confirme a reconciliação antes de qualquer novo envio.');return {ok:false,uncertain:true,error:'reconciliation required'};}
    const generation=bufferComposeEnsureGenerationUnderLock();
    if(!generation.ok){bufferComposeBlockedIntent={storageError:true};bufferComposeRenderReconciliation();bufferComposeUpdateControls();bufferComposeSetStatus(`${generation.error} Nenhum novo envio foi iniciado.`);return {ok:false,error:'generation unavailable'};}
    if(!bufferComposeIsConnected())return {ok:false,error:'Buffer not connected'};
    const confirmation=bufferComposeElement('buffer-compose-confirm');
    if(!confirmation?.checked){bufferComposeSetStatus('Marque a confirmação explícita antes de enviar.');return {ok:false,error:'confirmation required'};}
    if(!bufferComposeConfirmedGeneration||bufferComposeConfirmedGeneration!==generation.nonce){
      confirmation.checked=false;bufferComposeConfirmedGeneration=null;
      bufferComposeSetStatus('A geração de segurança mudou desde a confirmação. Confira novamente e marque a confirmação para autorizar um novo envio.');bufferComposeUpdateControls();
      return {ok:false,error:'confirmation stale'};
    }
    const built=bufferComposeBuildPayload();if(!built.ok){bufferComposeSetStatus(built.error);return built;}
    const {payload,channel}=built;
    const modeLabel=payload.mode==='customScheduled'?'agendar para '+payload.dueAt:'adicionar à fila';
    const deliveryLabel=payload.schedulingType==='notification'?'com lembrete manual':'com publicação automática';
    const intentId=bufferComposeNewIntentId();
    const intent={intentId,channel:String(channel.displayName||channel.name||'Canal Buffer').slice(0,160),service:String(channel.service||'').slice(0,40),attemptedAt:new Date().toISOString(),scheduledAt:typeof payload.dueAt==='string'?payload.dueAt:null,mode:payload.mode};
    const advanced=bufferComposeWriteGeneration(bufferComposeNewIntentId());
    const confirm=bufferComposeElement('buffer-compose-confirm');if(confirm)confirm.checked=false;
    bufferComposeConfirmedGeneration=null;
    bufferComposeUpdateControls();
    if(!advanced.ok){bufferComposeBlockedIntent={storageError:true};bufferComposeRenderReconciliation();bufferComposeUpdateControls();bufferComposeSetStatus(`${advanced.error} Nenhuma solicitação foi enviada; confirme novamente somente depois de restaurar o armazenamento.`);return {ok:false,error:'generation write failed'};}
    if(!bufferComposeStoreUncertainIntent(intent)){
      bufferComposeRenderReconciliation();bufferComposeUpdateControls();bufferComposeSetStatus('Falha ao salvar o bloqueio de segurança. Nenhuma solicitação foi enviada; corrija o armazenamento do navegador antes de tentar.');return {ok:false,error:'storage write failed'};
    }
    bufferComposeSetStatus('Enviando solicitação ao Buffer…');
    const controller=typeof AbortController==='function'?new AbortController():null;
    let timedOut=false;let timeoutHandle=null;
    if(controller)timeoutHandle=setTimeout(()=>{timedOut=true;controller.abort();},20000);
    try{
      const options={method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':intentId},body:JSON.stringify({...payload,confirmed:true})};
      if(controller)options.signal=controller.signal;
      const result=await bufferRequest('/api/buffer/posts',options);
      const post=result?.post;
      const validDueAt=typeof post?.dueAt==='string'&&Number.isFinite(Date.parse(post.dueAt));
      if(!post||!(typeof post.id==='string'||typeof post.id==='number')||typeof post.text!=='string'||(!validDueAt&&!(payload.mode==='addToQueue'&&post.dueAt===null))){
        bufferComposeRenderReconciliation();bufferComposeSetStatus('Resposta incompleta: o Buffer pode ter aceitado a solicitação. Não reenvie; confira o canal e horário no Buffer e confirme a verificação manual para liberar somente novos envios.');return {ok:false,uncertain:true,error:'invalid post response'};
      }
      // Prepare every fallible local value while the safety intent still exists.
      const when=validDueAt?new Intl.DateTimeFormat('pt-BR',{dateStyle:'short',timeStyle:'short'}).format(new Date(post.dueAt)):'horário ainda não definido';
      const timezone=bufferComposeTimezoneLabel();
      const channelLabel=channel.displayName||channel.name;
      const postId=String(post.id);
      const successStatus=`Solicitação aceita · ${channelLabel} · ${when} (${timezone}) · ${modeLabel} · ${deliveryLabel} · ID ${postId}. Se o bloqueio permanecer, reconcilie manualmente antes de qualquer novo envio.`;
      const successResult={ok:true,post:{id:post.id,text:post.text,dueAt:post.dueAt}};
      bufferComposeSetStatus(successStatus);
      bufferComposeClearIntent(intentId);
      return successResult;
    }catch(error){
      if(bufferComposeIsUncertain(error,timedOut)){
        try{bufferComposeRenderReconciliation();}catch{}
        const detail=timedOut?'O tempo de espera terminou.':'A confirmação não foi recebida.';
        try{bufferComposeSetStatus(`${detail} O resultado da solicitação é incerto; não reenvie. Confira o canal e horário no Buffer e confirme a verificação manual para liberar somente novos envios.`);}catch{}
        return {ok:false,uncertain:true,error:timedOut?'timeout':'network result uncertain'};
      }
      const cleared=bufferComposeClearIntent(intentId);
      bufferComposeSetStatus(cleared?`O Buffer recusou a solicitação (HTTP ${Number(error.status)}). Corrija os dados e revise antes de tentar novamente.`:`O Buffer recusou a solicitação, mas o armazenamento de segurança falhou. Novos envios permanecem bloqueados; confira manualmente antes de reconciliar.`);
      return {ok:false,error:'request rejected',status:Number(error.status)};
    }finally{if(timeoutHandle!==null)clearTimeout(timeoutHandle);}
  })).finally(()=>{bufferComposeSubmitting=false;bufferComposeRenderReconciliation();bufferComposeUpdateControls();});
}
