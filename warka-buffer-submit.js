const BUFFER_UNCERTAIN_INTENT_KEY='warka-buffer-uncertain-intent-v1';
let bufferComposeIntentSequence=0;
function bufferComposeReadUncertainIntent(){
  try{const value=JSON.parse(localStorage.getItem(BUFFER_UNCERTAIN_INTENT_KEY)||'null');return value&&typeof value.intentId==='string'?value:null;}
  catch{return null;}
}
let bufferComposeBlockedIntent=bufferComposeReadUncertainIntent();
function bufferComposeStoreUncertainIntent(intentId){
  bufferComposeBlockedIntent={intentId};
  try{localStorage.setItem(BUFFER_UNCERTAIN_INTENT_KEY,JSON.stringify(bufferComposeBlockedIntent));}catch{}
  bufferComposeUpdateControls();
}
function bufferComposeClearIntent(intentId){
  if(bufferComposeBlockedIntent?.intentId===intentId)bufferComposeBlockedIntent=null;
  try{if(JSON.parse(localStorage.getItem(BUFFER_UNCERTAIN_INTENT_KEY)||'null')?.intentId===intentId)localStorage.removeItem(BUFFER_UNCERTAIN_INTENT_KEY);}catch{}
  bufferComposeUpdateControls();
}
function bufferComposeNewIntentId(){
  if(typeof crypto!=='undefined'&&typeof crypto.randomUUID==='function')return crypto.randomUUID();
  bufferComposeIntentSequence++;
  return `${Date.now().toString(36)}-${bufferComposeIntentSequence.toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}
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
  if(!bufferComposeTextOnlyScheduleSupported(channel,schedulingType))return {ok:false,error:'Este fluxo de texto simples só permite publicação automática neste canal.'};
  const payload={organizationId:channel.organizationId,channelId:channel.id,text,mode,schedulingType};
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
function bufferComposeIsUncertain(error,timedOut){return timedOut||!Number.isFinite(Number(error?.status))||Number(error?.status)>=500||Number(error?.status)===409;}
async function submitBufferCompose(){
  if(bufferComposeBlockedIntent){bufferComposeSetStatus('Há uma solicitação Buffer com resultado incerto. Não reenvie; reconcilie-a com segurança antes de criar outra.');return {ok:false,uncertain:true,error:'reconciliation required'};}
  if(bufferComposeSubmitting)return {ok:false,error:'request already in progress'};
  if(!bufferComposeIsConnected())return {ok:false,error:'Buffer not connected'};
  if(!bufferComposeElement('buffer-compose-confirm')?.checked){bufferComposeSetStatus('Marque a confirmação explícita antes de enviar.');return {ok:false,error:'confirmation required'};}
  const built=bufferComposeBuildPayload();if(!built.ok){bufferComposeSetStatus(built.error);return built;}
  const {payload,channel}=built;
  const modeLabel=payload.mode==='customScheduled'?'agendar para '+payload.dueAt:'adicionar à fila';
  const deliveryLabel=payload.schedulingType==='notification'?'com lembrete manual':'com publicação automática';
  const button=bufferComposeElement('buffer-compose-submit');
  const intentId=bufferComposeNewIntentId();
  bufferComposeStoreUncertainIntent(intentId);
  bufferComposeSubmitting=true;bufferComposeUpdateControls();bufferComposeSetStatus('Enviando solicitação ao Buffer…');
  const controller=typeof AbortController==='function'?new AbortController():null;
  let timedOut=false;let timeoutHandle=null;
  if(controller)timeoutHandle=setTimeout(()=>{timedOut=true;controller.abort();},20000);
  try{
    const options={method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':intentId},body:JSON.stringify(payload)};
    if(controller)options.signal=controller.signal;
    const result=await bufferRequest('/api/buffer/posts',options);
    const post=result?.post;
    const validDueAt=typeof post?.dueAt==='string'&&Number.isFinite(Date.parse(post.dueAt));
    if(!post||!(typeof post.id==='string'||typeof post.id==='number')||typeof post.text!=='string'||(!validDueAt&&!(payload.mode==='addToQueue'&&post.dueAt===null))){
      bufferComposeStoreUncertainIntent(intentId);
      bufferComposeSetStatus('Resposta incompleta: o Buffer pode ter aceitado a solicitação. Não reenvie; confira os agendamentos no Buffer antes de qualquer nova ação.');
      return {ok:false,uncertain:true,error:'invalid post response'};
    }
    bufferComposeClearIntent(intentId);
    const when=validDueAt?new Intl.DateTimeFormat('pt-BR',{dateStyle:'short',timeStyle:'short'}).format(new Date(post.dueAt)):'horário ainda não definido';
    bufferComposeSetStatus(`Solicitação aceita · ${channel.displayName||channel.name} · ${when} (${bufferComposeTimezoneLabel()}) · ${modeLabel} · ${deliveryLabel} · ID ${String(post.id)}.`);
    const confirm=bufferComposeElement('buffer-compose-confirm');if(confirm)confirm.checked=false;
    return {ok:true,post:{id:post.id,text:post.text,dueAt:post.dueAt}};
  }catch(error){
    if(bufferComposeIsUncertain(error,timedOut)){
      bufferComposeStoreUncertainIntent(intentId);
      const detail=timedOut?'O tempo de espera terminou.':'A confirmação não foi recebida.';
      bufferComposeSetStatus(`${detail} O resultado da solicitação é incerto; não reenvie. Confira os agendamentos no Buffer antes de qualquer nova ação.`);
      return {ok:false,uncertain:true,error:timedOut?'timeout':'network result uncertain'};
    }
    bufferComposeClearIntent(intentId);
    bufferComposeSetStatus(`O Buffer recusou a solicitação (HTTP ${Number(error.status)}). Corrija os dados e revise antes de tentar novamente.`);
    return {ok:false,error:'request rejected',status:Number(error.status)};
  }finally{
    if(timeoutHandle!==null)clearTimeout(timeoutHandle);
    bufferComposeSubmitting=false;bufferComposeUpdateControls();
  }
}
function bufferComposeOnFormChange(event){
  if(event?.target?.id!=='buffer-compose-confirm'){
    const confirmation=bufferComposeElement('buffer-compose-confirm');if(confirmation)confirmation.checked=false;
  }
  const delivery=bufferComposeElement('buffer-compose-scheduling');
  const note=bufferComposeElement('buffer-compose-delivery-note');
  if(delivery&&note){
    if(delivery.value==='notification'){
      const channel=bufferComposeSelectedChannel();
      const support=bufferComposeTextOnlySupport(channel);
      note.textContent=support.supported?'Este fluxo só agenda automaticamente para canais de texto simples; lembretes não estão disponíveis para estes canais.':'Lembretes exigem um canal compatível e um dispositivo ativo; os canais que exigem mídia/metadados não podem ser usados neste fluxo.';
    }else note.textContent='O Buffer tentará publicar automaticamente no horário escolhido. Canais com publicação por notificação precisam de dispositivo ativo; esse requisito não se aplica ao agendamento automático.';
  }
  bufferComposeUpdateControls();
}
function initBufferCompose(){
  const timezone=bufferComposeElement('buffer-compose-timezone');if(timezone)timezone.textContent=`Data e hora serão interpretadas no fuso local deste dispositivo: ${bufferComposeTimezoneLabel()}. O envio à API usa UTC.`;
  const load=bufferComposeElement('buffer-compose-load-channels');if(load)load.addEventListener('click',loadBufferChannels);
  const submit=bufferComposeElement('buffer-compose-submit');if(submit)submit.addEventListener('click',submitBufferCompose);
  for(const id of ['buffer-compose-channel','buffer-compose-text','buffer-compose-mode','buffer-compose-scheduling','buffer-compose-datetime','buffer-compose-confirm']){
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
  bufferComposeUpdateControls();
  if(bufferComposeBlockedIntent)bufferComposeSetStatus('Há uma solicitação Buffer com resultado incerto. Não reenvie; reconcilie-a com segurança antes de criar outra.');
  else if(!bufferComposeIsConnected())bufferComposeSetStatus('Conecte o Buffer para carregar canais.');
}
initBufferCompose();
