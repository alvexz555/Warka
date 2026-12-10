// Explicit, confirmation-gated Buffer channel and scheduling UI.
let bufferComposeChannels=[];
let bufferComposeChannelsLoaded=false;
let bufferComposeChannelsLoading=false;
let bufferComposeSubmitting=false;
let bufferComposeRequestSequence=0;

function bufferComposeElement(id){return document.getElementById(id);}
function bufferComposeSetStatus(message){const node=bufferComposeElement('buffer-compose-status');if(node)node.textContent=message;}
function bufferComposeIsConnected(){return typeof bufferConnectionState!=='undefined'&&bufferConnectionState==='connected';}
function bufferComposeSelectedChannel(){
  const select=bufferComposeElement('buffer-compose-channel');
  const index=Number(select?.value);
  return Number.isInteger(index)&&index>=0?bufferComposeChannels[index]||null:null;
}
// Mirrors Buffer's create_post minimums: this UI sends no assets or service metadata.
function bufferComposeTextOnlySupport(channel){
  const service=typeof channel?.service==='string'?channel.service.toLowerCase():'';
  const type=typeof channel?.type==='string'?channel.type.toLowerCase():'';
  const textOnlyServices=['twitter','mastodon','threads','bluesky','linkedin','substack'];
  if(textOnlyServices.includes(service)&&(type==='profile'||(service==='linkedin'&&type==='page')))return {supported:true,reason:''};
  if(service==='instagram'&&['profile','business'].includes(type))return {supported:true,reason:''};
  if(service==='instagram')return {supported:false,reason:'tipo de conta Instagram não reconhecido'};
  if(service==='tiktok')return {supported:false,reason:'exige imagem ou vídeo'};
  if(service==='pinterest')return {supported:false,reason:'exige imagem e seleção do quadro em metadados'};
  if(service==='youtube')return {supported:false,reason:'exige vídeo, título e categoria'};
  if(service==='facebook')return {supported:false,reason:'exige tipo da publicação em metadados'};
  if(service==='googlebusiness')return {supported:false,reason:'exige tipo da publicação em metadados'};
  return {supported:false,reason:'serviço ou tipo de canal não reconhecido para texto simples'};
}
function bufferComposeTextOnlyScheduleSupported(channel,schedulingType){
  if(!bufferComposeTextOnlySupport(channel).supported)return false;
  if(channel?.service?.toLowerCase()==='instagram')return channel?.type?.toLowerCase()==='profile'?schedulingType==='notification':['automatic','notification'].includes(schedulingType);
  return schedulingType==='automatic';
}
let bufferComposeMedia=null;
let bufferComposeUploading=false;
let bufferComposeMediaSequence=0;
function bufferComposeHasMedia(channel){
  return !!bufferComposeMedia&&bufferComposeMedia.channelId===String(channel?.id)&&bufferComposeMedia.organizationId===String(channel?.organizationId)&&bufferComposeMedia.file===bufferComposeElement('buffer-compose-media')?.files?.[0];
}
function bufferComposeClearMedia(){bufferComposeMedia=null;bufferComposeMediaSequence++;}
async function uploadBufferComposeMedia(){
  const channel=bufferComposeSelectedChannel(), file=bufferComposeElement('buffer-compose-media')?.files?.[0];
  const status=bufferComposeElement('buffer-compose-media-status');
  const message=s=>{if(status)status.textContent=s;};
  if(bufferComposeUploading||!bufferComposeIsConnected()||channel?.service?.toLowerCase()!=='instagram'||!file)return;
  const extension=(file.name.split('.').pop()||'').toLowerCase();
  const kind=['jpg','jpeg','png'].includes(extension)?'image':extension==='mp4'?'video':null;
  if(!kind||file.size<=0||file.size>(kind==='image'?10:50)*1024*1024){message('Escolha JPG/PNG de até 10 MB ou MP4 de até 50 MB.');return;}
  bufferComposeClearMedia();const sequence=bufferComposeMediaSequence;
  const confirmation=bufferComposeElement('buffer-compose-confirm');if(confirmation)confirmation.checked=false;
  bufferComposeConfirmedGeneration=null;
  bufferComposeUploading=true;bufferComposeUpdateControls();message('Enviando arquivo ao Buffer. Isso não cria uma publicação.');
  try{
    const filename=(kind==='image'?(extension==='png'?'imagem.png':'imagem.jpg'):'video.mp4');
    const result=await bufferRequest('/api/buffer/assets',{method:'POST',headers:{'Content-Type':'application/octet-stream','X-Buffer-Organization-Id':String(channel.organizationId),'X-Buffer-Media-Kind':kind,'X-Buffer-Filename':filename},body:file});
    if(sequence!==bufferComposeMediaSequence||bufferComposeSelectedChannel()!==channel||bufferComposeElement('buffer-compose-media')?.files?.[0]!==file)return;
    if(!result?.asset||typeof result.asset.id!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(result.asset.id)||result.asset.kind!==kind)throw new Error('invalid response');
    bufferComposeMedia={id:result.asset.id,kind,channelId:String(channel.id),organizationId:String(channel.organizationId),file};
    message('Arquivo enviado. Confira o texto e o horário antes de confirmar a publicação.');
  }catch(error){message(error?.status===403?'Não foi possível enviar. Reconecte o Buffer para autorizar mídia e tente novamente.':'Não foi possível confirmar o envio do arquivo. Nenhuma publicação foi criada.');}
  finally{bufferComposeUploading=false;bufferComposeUpdateControls();}
}
function bufferComposeUpdateControls(){
  const blocked=!!(typeof bufferComposeBlockedIntent!=='undefined'&&bufferComposeBlockedIntent);
  const connected=bufferComposeIsConnected();
  const load=bufferComposeElement('buffer-compose-load-channels');
  if(load)load.disabled=!connected||bufferComposeChannelsLoading||bufferComposeSubmitting;
  const select=bufferComposeElement('buffer-compose-channel');
  if(select)select.disabled=!connected||bufferComposeChannelsLoading||bufferComposeSubmitting||!bufferComposeChannelsLoaded;
  const selectedMediaChannel=bufferComposeSelectedChannel();
  const instagram=selectedMediaChannel?.service?.toLowerCase()==='instagram';
  const mediaWrap=bufferComposeElement('buffer-compose-media-wrap');if(mediaWrap)mediaWrap.hidden=!instagram;
  const mediaInput=bufferComposeElement('buffer-compose-media');if(mediaInput)mediaInput.disabled=!connected||bufferComposeUploading||bufferComposeSubmitting||blocked;
  const upload=bufferComposeElement('buffer-compose-media-upload');if(upload)upload.disabled=!connected||!instagram||!mediaInput?.files?.[0]||bufferComposeUploading||bufferComposeSubmitting||blocked;
  const submit=bufferComposeElement('buffer-compose-submit');
  if(submit){
    const confirmed=!!bufferComposeElement('buffer-compose-confirm')?.checked;
    const selected=bufferComposeSelectedChannel();
    const support=bufferComposeTextOnlySupport(selected);
    const schedulingType=bufferComposeElement('buffer-compose-scheduling')?.value;
    const notificationNeedsDevice=schedulingType==='notification'&&!selected?.hasActiveMemberDevice;
    const unsupportedSchedule=!!selected&&support.supported&&!bufferComposeTextOnlyScheduleSupported(selected,schedulingType);
    submit.disabled=!connected||!bufferComposeChannelsLoaded||!selected||!support.supported||notificationNeedsDevice||unsupportedSchedule||(instagram&&!bufferComposeHasMedia(selected))||bufferComposeUploading||bufferComposeSubmitting||blocked||!confirmed;
  }
  for(const id of ['buffer-compose-text','buffer-compose-mode','buffer-compose-scheduling','buffer-compose-datetime','buffer-compose-confirm']){
    const field=bufferComposeElement(id);if(field)field.disabled=!connected||bufferComposeSubmitting||blocked;
  }
  const reconcileCheckbox=bufferComposeElement('buffer-compose-reconcile-confirm');
  const reconcileButton=bufferComposeElement('buffer-compose-reconcile-button');
  if(reconcileButton)reconcileButton.disabled=!blocked||!!bufferComposeBlockedIntent?.storageError||!reconcileCheckbox?.checked;
  const reconcilePanel=bufferComposeElement('buffer-compose-reconcile');
  if(reconcilePanel)reconcilePanel.hidden=!blocked;
  if(blocked&&typeof bufferComposeRenderReconciliation==='function')bufferComposeRenderReconciliation();
  const wrap=bufferComposeElement('buffer-compose-datetime-wrap');
  const mode=bufferComposeElement('buffer-compose-mode');
  if(wrap&&mode)wrap.style.display=mode.value==='customScheduled'?'block':'none';
}
function bufferComposeTimezoneLabel(){
  try{return Intl.DateTimeFormat().resolvedOptions().timeZone||'fuso local do dispositivo';}
  catch{return 'fuso local do dispositivo';}
}
function bufferComposeRenderChannels(channels){
  const select=bufferComposeElement('buffer-compose-channel');if(!select)return;
  const previous=bufferComposeSelectedChannel();
  select.replaceChildren();
  const prompt=document.createElement('option');prompt.value='';prompt.textContent=channels.length?'Selecione um canal':'Nenhum canal disponível';select.appendChild(prompt);
  channels.forEach((channel,index)=>{
    const option=document.createElement('option');option.value=String(index);
    const label=channel.displayName||channel.name;
    const support=bufferComposeTextOnlySupport(channel);
    option.textContent=[label,channel.service,channel.hasActiveMemberDevice?'':'sem dispositivo ativo para lembretes',support.supported?'':`indisponível: ${support.reason}`].filter(Boolean).join(' · ');
    option.disabled=!support.supported;
    select.appendChild(option);
  });
  if(previous){const index=channels.findIndex(channel=>String(channel.id)===String(previous.id)&&String(channel.organizationId)===String(previous.organizationId)&&bufferComposeTextOnlySupport(channel).supported);if(index>=0)select.value=String(index);}
}
function bufferComposeValidateChannels(payload){
  if(!payload||typeof payload!=='object'||!Array.isArray(payload.channels))return {ok:false,error:'A resposta do Buffer não trouxe uma lista de canais válida.'};
  for(const channel of payload.channels){
    if(!channel||typeof channel!=='object'||Array.isArray(channel)||
      !(typeof channel.id==='string'||typeof channel.id==='number')||String(channel.id).trim()===''||
      typeof channel.name!=='string'||typeof channel.displayName!=='string'||typeof channel.service!=='string'||
      typeof channel.type!=='string'||typeof channel.hasActiveMemberDevice!=='boolean'||
      !(typeof channel.organizationId==='string'||typeof channel.organizationId==='number')||String(channel.organizationId).trim()===''){
      return {ok:false,error:'Um canal retornado tem dados incompletos; a resposta não será tratada como uma lista vazia.'};
    }
  }
  return {ok:true,channels:payload.channels};
}
async function loadBufferChannels(){
  if(!bufferComposeIsConnected()||bufferComposeChannelsLoading||bufferComposeSubmitting)return {ok:false,error:'Buffer not connected'};
  bufferComposeChannelsLoading=true;bufferComposeUpdateControls();bufferComposeSetStatus('Carregando canais disponíveis do Buffer…');
  const requestId=++bufferComposeRequestSequence;
  try{
    const payload=await bufferRequest('/api/buffer/channels');
    if(requestId!==bufferComposeRequestSequence)return {ok:false,stale:true};
    const result=bufferComposeValidateChannels(payload);
    if(!result.ok){bufferComposeChannels=[];bufferComposeChannelsLoaded=false;bufferComposeRenderChannels([]);bufferComposeSetStatus(result.error);return result;}
    bufferComposeChannels=result.channels;bufferComposeChannelsLoaded=true;bufferComposeRenderChannels(bufferComposeChannels);
    const ready=bufferComposeChannels.filter(channel=>bufferComposeTextOnlySupport(channel).supported).length;
    const unsupported=bufferComposeChannels.length-ready;
    bufferComposeSetStatus(ready?`${ready} canal(is) compatível(is) com publicação somente de texto.${unsupported?` ${unsupported} canal(is) indisponível(is) aqui: exige(m) mídia/metadados ou tipo não reconhecido.`:''}`:'Nenhum canal compatível com publicação somente de texto. Instagram, TikTok e Pinterest exigem mídia; YouTube também exige vídeo e metadados; outros tipos não reconhecidos ficam bloqueados.');
    return {ok:true,count:bufferComposeChannels.length,ready,unsupported};
  }catch(error){
    bufferComposeChannels=[];bufferComposeChannelsLoaded=false;bufferComposeRenderChannels([]);
    bufferComposeSetStatus('Não foi possível carregar os canais. Verifique a conexão e tente novamente.');
    return {ok:false,error:'channel request failed'};
  }finally{bufferComposeChannelsLoading=false;bufferComposeUpdateControls();}
}
