// Read-only Buffer analytics. Uses the existing authenticated Warka request helper.
let bufferAnalyticsChannels=[];
let bufferAnalyticsChannelsLoading=false;
let bufferAnalyticsLoading=false;
let bufferAnalyticsRequestId=0;

function bufferAnalyticsElement(id){return document.getElementById(id);}
function bufferAnalyticsSetNote(message){const node=bufferAnalyticsElement('buffer-analytics-note');if(node)node.textContent=message;}
function bufferAnalyticsClearResults(){
  const root=bufferAnalyticsElement('buffer-analytics-results');if(root)root.replaceChildren();
  const updated=bufferAnalyticsElement('buffer-analytics-updated');if(updated)updated.textContent='';
}
function bufferAnalyticsMessage(message){
  const root=bufferAnalyticsElement('buffer-analytics-results');if(!root)return;
  const note=document.createElement('p');note.className='empty-note';note.textContent=message;root.replaceChildren(note);
}
function bufferAnalyticsUpdateControls(){
  const load=bufferAnalyticsElement('buffer-analytics-load-channels');
  if(load)load.disabled=bufferAnalyticsChannelsLoading||bufferAnalyticsLoading;
  const select=bufferAnalyticsElement('buffer-analytics-channel');
  if(select)select.disabled=bufferAnalyticsChannelsLoading||bufferAnalyticsLoading||bufferAnalyticsChannels.length===0;
  const query=bufferAnalyticsElement('buffer-analytics-query');
  if(query)query.disabled=bufferAnalyticsChannelsLoading||bufferAnalyticsLoading||!bufferAnalyticsSelectedChannel();
}
function bufferAnalyticsSelectedChannel(){
  const select=bufferAnalyticsElement('buffer-analytics-channel');
  if(!select||select.value==='')return null;
  const index=Number(select.value);
  return Number.isInteger(index)&&index>=0?bufferAnalyticsChannels[index]||null:null;
}
function bufferAnalyticsValidateChannels(payload){
  if(!payload||typeof payload!=='object'||Array.isArray(payload)||!Array.isArray(payload.channels))return {ok:false};
  for(const channel of payload.channels){
    if(!channel||typeof channel!=='object'||Array.isArray(channel)||
       !(typeof channel.id==='string'||typeof channel.id==='number')||String(channel.id).trim()===''||
       !(typeof channel.organizationId==='string'||typeof channel.organizationId==='number')||String(channel.organizationId).trim()===''||
       typeof channel.name!=='string'||typeof channel.service!=='string')return {ok:false};
  }
  return {ok:true,channels:payload.channels};
}
function bufferAnalyticsRenderChannels(channels){
  const select=bufferAnalyticsElement('buffer-analytics-channel');if(!select)return;
  select.replaceChildren();
  const placeholder=document.createElement('option');placeholder.value='';
  placeholder.textContent=channels.length?'Selecione um canal':'Nenhum canal identificável encontrado';
  select.appendChild(placeholder);
  channels.forEach((channel,index)=>{
    const option=document.createElement('option');option.value=String(index);
    option.textContent=[channel.displayName||channel.name,channel.service].filter(Boolean).join(' · ');
    select.appendChild(option);
  });
  select.value='';
}
async function loadBufferAnalyticsChannels(){
  if(bufferAnalyticsChannelsLoading||bufferAnalyticsLoading)return {ok:false};
  bufferAnalyticsChannelsLoading=true;bufferAnalyticsUpdateControls();bufferAnalyticsClearResults();
  bufferAnalyticsSetNote('Carregando canais identificáveis do Buffer…');
  try{
    const payload=await bufferRequest('/api/buffer/channels');
    const result=bufferAnalyticsValidateChannels(payload);
    if(!result.ok){
      bufferAnalyticsChannels=[];bufferAnalyticsRenderChannels([]);
      bufferAnalyticsSetNote('A resposta de canais do Buffer está incompleta e não será tratada como vazia.');
      return result;
    }
    bufferAnalyticsChannels=result.channels;bufferAnalyticsRenderChannels(bufferAnalyticsChannels);
    bufferAnalyticsSetNote(bufferAnalyticsChannels.length?'Selecione um canal e consulte as métricas quando quiser.':'Nenhum canal identificável foi retornado pelo Buffer.');
    return {ok:true,count:bufferAnalyticsChannels.length};
  }catch(error){
    bufferAnalyticsChannels=[];bufferAnalyticsRenderChannels([]);
    bufferAnalyticsSetNote('Não foi possível carregar canais do Buffer. Verifique a conexão e tente novamente.');
    return {ok:false,error:'channel request failed'};
  }finally{bufferAnalyticsChannelsLoading=false;bufferAnalyticsUpdateControls();}
}
function bufferAnalyticsValidatePayload(payload){
  if(!payload||typeof payload!=='object'||Array.isArray(payload)||!Array.isArray(payload.metrics)||
     typeof payload.startDateTime!=='string'||!Number.isFinite(Date.parse(payload.startDateTime))||
     typeof payload.endDateTime!=='string'||!Number.isFinite(Date.parse(payload.endDateTime))||
     !(payload.metricsUpdatedAt===null||typeof payload.metricsUpdatedAt==='string'&&Number.isFinite(Date.parse(payload.metricsUpdatedAt))))return {ok:false};
  for(const metric of payload.metrics){
    if(!metric||typeof metric!=='object'||Array.isArray(metric)||typeof metric.type!=='string'||!metric.type.trim()||
       !(typeof metric.value==='number'&&Number.isFinite(metric.value)||typeof metric.value==='string')||
       typeof metric.unit!=='string')return {ok:false};
  }
  return {ok:true};
}
function bufferAnalyticsFormatDate(value){
  const date=new Date(value);
  try{return new Intl.DateTimeFormat('pt-BR',{dateStyle:'short',timeStyle:'short'}).format(date);}
  catch{return value;}
}
function bufferAnalyticsRender(payload){
  const validation=bufferAnalyticsValidatePayload(payload);
  if(!validation.ok){bufferAnalyticsMessage('A resposta de métricas do Buffer está incompleta e não será exibida como vazia.');return validation;}
  const root=bufferAnalyticsElement('buffer-analytics-results');if(!root)return {ok:true,count:payload.metrics.length};
  root.replaceChildren();
  if(payload.metrics.length===0){
    const empty=document.createElement('p');empty.className='empty-note';empty.textContent='Nenhuma métrica foi retornada para este canal no período consultado.';root.appendChild(empty);
  }else{
    const list=document.createElement('dl');
    list.style.cssText='display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px;margin:0';
    payload.metrics.forEach(metric=>{
      const card=document.createElement('div');card.style.cssText='border:1px solid #ececef;border-radius:8px;padding:12px';
      const term=document.createElement('dt');term.textContent=metric.type;term.style.cssText='font-size:12px;color:#777;margin-bottom:6px';
      const value=document.createElement('dd');value.textContent=`${String(metric.value)}${metric.unit?` ${metric.unit}`:''}`;value.style.cssText='font-size:18px;font-weight:600;margin:0;overflow-wrap:anywhere';
      card.append(term,value);list.appendChild(card);
    });
    root.appendChild(list);
  }
  const updated=bufferAnalyticsElement('buffer-analytics-updated');
  if(updated)updated.textContent=`Período retornado: ${bufferAnalyticsFormatDate(payload.startDateTime)} – ${bufferAnalyticsFormatDate(payload.endDateTime)}${payload.metricsUpdatedAt?` · Atualização mais recente entre as publicações: ${bufferAnalyticsFormatDate(payload.metricsUpdatedAt)}`:''}`;
  return {ok:true,count:payload.metrics.length};
}
function bufferAnalyticsErrorMessage(error){
  const code=typeof error?.code==='string'&&/^[A-Z0-9_]{1,80}$/.test(error.code)?error.code:
    typeof error?.message==='string'&&/^[a-z][a-z0-9_]{0,79}$/.test(error.message)?error.message:'';
  if(['BUFFER_ANALYTICS_NOT_CONFIGURED','not_configured'].includes(code))return 'Analytics Buffer não configurado no servidor. A chave pessoal deve ser definida apenas no servidor; não a informe aqui.';
  if(code==='channel_unavailable')return 'Canal indisponível para a chave de Analytics. Confira se ela pertence à mesma conta conectada ao Buffer.';
  return code?`Não foi possível consultar Analytics Buffer (código: ${code}).`:'Não foi possível consultar Analytics Buffer. Verifique a conexão e tente novamente.';
}
async function loadBufferAnalytics(){
  const channel=bufferAnalyticsSelectedChannel();
  if(!channel||bufferAnalyticsLoading||bufferAnalyticsChannelsLoading)return {ok:false,error:'channel not selected'};
  const requestId=++bufferAnalyticsRequestId;
  bufferAnalyticsLoading=true;bufferAnalyticsUpdateControls();bufferAnalyticsClearResults();
  bufferAnalyticsSetNote('Consultando métricas experimentais do Buffer para os últimos 30 dias…');
  try{
    const query=new URLSearchParams({organizationId:String(channel.organizationId),channelId:String(channel.id)});
    const payload=await bufferRequest(`/api/buffer/analytics?${query.toString()}`);
    if(requestId!==bufferAnalyticsRequestId)return {ok:false,stale:true};
    // Accept the documented flat shape and the current backend's nested period shape.
    const resultPayload=payload&&typeof payload==='object'&&payload.period&&typeof payload.period==='object'
      ?{...payload,startDateTime:payload.period.startDateTime,endDateTime:payload.period.endDateTime}:payload;
    const result=bufferAnalyticsRender(resultPayload);
    bufferAnalyticsSetNote(result.ok?'Consulta Buffer concluída. Os resultados são experimentais.':'Não foi possível validar a resposta de Analytics Buffer.');
    return result;
  }catch(error){
    if(requestId!==bufferAnalyticsRequestId)return {ok:false,stale:true};
    bufferAnalyticsMessage(bufferAnalyticsErrorMessage(error));
    bufferAnalyticsSetNote('A consulta de Analytics Buffer falhou.');
    return {ok:false,error:'analytics request failed'};
  }finally{
    if(requestId===bufferAnalyticsRequestId){bufferAnalyticsLoading=false;bufferAnalyticsUpdateControls();}
  }
}
function bufferAnalyticsInit(){
  const load=bufferAnalyticsElement('buffer-analytics-load-channels');
  if(load)load.addEventListener('click',loadBufferAnalyticsChannels);
  const query=bufferAnalyticsElement('buffer-analytics-query');
  if(query)query.addEventListener('click',loadBufferAnalytics);
  const select=bufferAnalyticsElement('buffer-analytics-channel');
  if(select)select.addEventListener('change',()=>{bufferAnalyticsClearResults();bufferAnalyticsUpdateControls();});
  bufferAnalyticsUpdateControls();
}
bufferAnalyticsInit();
