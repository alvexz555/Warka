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
function bufferComposeUpdateControls(){
  const connected=bufferComposeIsConnected();
  const load=bufferComposeElement('buffer-compose-load-channels');
  if(load)load.disabled=!connected||bufferComposeChannelsLoading||bufferComposeSubmitting;
  const select=bufferComposeElement('buffer-compose-channel');
  if(select)select.disabled=!connected||bufferComposeChannelsLoading||bufferComposeSubmitting||!bufferComposeChannelsLoaded;
  const submit=bufferComposeElement('buffer-compose-submit');
  if(submit){
    const confirmed=!!bufferComposeElement('buffer-compose-confirm')?.checked;
    submit.disabled=!connected||!bufferComposeChannelsLoaded||!bufferComposeSelectedChannel()||bufferComposeSubmitting||!confirmed;
  }
  for(const id of ['buffer-compose-text','buffer-compose-mode','buffer-compose-scheduling','buffer-compose-datetime','buffer-compose-confirm']){
    const field=bufferComposeElement(id);if(field)field.disabled=!connected||bufferComposeSubmitting;
  }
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
    option.textContent=[label,channel.service,channel.hasActiveMemberDevice?'':'sem dispositivo ativo'].filter(Boolean).join(' · ');
    option.disabled=!channel.hasActiveMemberDevice;
    select.appendChild(option);
  });
  if(previous){const index=channels.findIndex(channel=>String(channel.id)===String(previous.id)&&String(channel.organizationId)===String(previous.organizationId)&&channel.hasActiveMemberDevice);if(index>=0)select.value=String(index);}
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
    const ready=bufferComposeChannels.filter(channel=>channel.hasActiveMemberDevice).length;
    bufferComposeSetStatus(ready?`${ready} canal(is) pronto(s) para agendamento.`:'Nenhum canal com dispositivo ativo. Verifique a conexão dos canais no Buffer.');
    return {ok:true,count:bufferComposeChannels.length,ready};
  }catch(error){
    bufferComposeChannels=[];bufferComposeChannelsLoaded=false;bufferComposeRenderChannels([]);
    bufferComposeSetStatus('Não foi possível carregar os canais. Verifique a conexão e tente novamente.');
    return {ok:false,error:'channel request failed'};
  }finally{bufferComposeChannelsLoading=false;bufferComposeUpdateControls();}
}
